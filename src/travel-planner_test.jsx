import { useState, useEffect, useRef } from "react";

import { GoogleGenerativeAI } from "@google/generative-ai";

const geminiAPIKey = import.meta.env.VITE_GEMINI_API_KEY;
const genAI = new GoogleGenerativeAI(geminiAPIKey);
const model = genAI.getGenerativeModel({
    model: "gemini-3.1-flash-lite-preview"
});
console.log(geminiAPIKey)

const GOOGLE_FONTS = `@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600;700&family=DM+Sans:wght@300;400;500;600&display=swap');`;

const DAY_COLORS = ["#f5a623", "#4f9cf9", "#34d399", "#e879f9", "#fb7185"];

const WEATHER = [
    { icon: "☀️", condition: "Sunny", temp: "18°C" },
    { icon: "🌤️", condition: "Partly Cloudy", temp: "15°C" },
    { icon: "🌧️", condition: "Light Rain", temp: "12°C" },
    { icon: "⛅", condition: "Overcast", temp: "14°C" },
    { icon: "☀️", condition: "Sunny", temp: "17°C" },
];

const INTERESTS = ["🏛️ Museums", "🌿 Parks", "🍽️ Local Food", "🌙 Nightlife", "💎 Hidden Gems", "🎭 Arts", "🛍️ Shopping", "🏖️ Nature"];
const TRANSPORTS = [{ label: "🚶 Walk", val: "walk" }, { label: "🚌 Transit", val: "transit" }, { label: "🚕 Taxi", val: "taxi" }];
const BUDGETS = [{ label: "💰 Budget", val: "budget" }, { label: "🎯 Mid-range", val: "mid" }, { label: "✨ Luxury", val: "luxury" }];

// Geocode cache to avoid repeated queries
const geocodeCache = {};

function typeIcon(t) {
    return { museum: "🏛️", park: "🌿", food: "🍽️", "local-food": "🥘", nightlife: "🌙", "hidden-gem": "💎", arts: "🎭" }[t] || "📍";
}

function timeToMins(t = "") {
    const m = t.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!m) return 0;
    let h = parseInt(m[1]), mn = parseInt(m[2]), period = m[3].toUpperCase();
    if (period === "PM" && h !== 12) h += 12;
    if (period === "AM" && h === 12) h = 0;
    return h * 60 + mn;
}

// ── Geocoding (Photon API) ───────────────────────────────────────────────────
async function geocodeAddress(address) {
    if (geocodeCache[address]) return geocodeCache[address];
    try {
        // Photon is more lenient than Nominatim, but we'll keep a small delay
        await new Promise(r => setTimeout(r, 50));
        const res = await fetch(
            `https://photon.komoot.io/api/?q=${encodeURIComponent(address)}&limit=1`
        );
        const data = await res.json();
        if (data.features?.[0]) {
            // Photon returns [lon, lat], Leaflet wants [lat, lon]
            const [lon, lat] = data.features[0].geometry.coordinates;
            const coord = [lat, lon];
            geocodeCache[address] = coord;
            return coord;
        }
    } catch (e) { console.error("Geocode error:", e); }
    return null;
}

// ── OSRM Route ────────────────────────────────────────────────────────────────
async function fetchOSRMRoute(coords, profile = "foot") {
    // profile: foot | car | bike
    try {
        const coordStr = coords.map(c => `${c[1]},${c[0]}`).join(";");
        const res = await fetch(
            `https://router.project-osrm.org/route/v1/${profile}/${coordStr}?overview=full&geometries=geojson`
        );
        const data = await res.json();
        if (data.routes?.[0]) {
            return data.routes[0].geometry.coordinates.map(c => [c[1], c[0]]);
        }
    } catch { }
    return null;
}

function haversine(c1, c2) {
    if (!c1 || !c2) return null;
    const R = 6371;
    const dLat = (c2[0] - c1[0]) * Math.PI / 180;
    const dLon = (c2[1] - c1[1]) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(c1[0] * Math.PI / 180) * Math.cos(c2[0] * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function optimiseRoute(activities, startCoord) {
    if (!activities.length) return activities;
    const sorted = [...activities].sort((a, b) => timeToMins(a.time) - timeToMins(b.time));
    const result = [];
    const remaining = sorted.map(a => ({ ...a }));
    let currentTime = timeToMins(sorted[0]?.time || "8:00 AM");
    let lastCoord = startCoord || sorted.find(a => a.coord)?.coord;
    while (remaining.length > 0) {
        const eligible = remaining.filter(a => timeToMins(a.time) <= currentTime);
        if (eligible.length === 0) {
            const nextTime = Math.min(...remaining.map(a => timeToMins(a.time)));
            currentTime = nextTime;
            continue;
        }
        const eligibleLocked = eligible.filter(a => a.locked);
        const pool = eligibleLocked.length > 0 ? eligibleLocked : eligible;
        let bestIdx = -1, bestDist = Infinity;
        pool.forEach(act => {
            if (!act.coord || !lastCoord) return;
            const d = Math.hypot(act.coord[0] - lastCoord[0], act.coord[1] - lastCoord[1]);
            if (d < bestDist) { bestDist = d; bestIdx = remaining.indexOf(act); }
        });
        if (bestIdx === -1) bestIdx = remaining.indexOf(pool[0]);
        const chosen = remaining[bestIdx];
        result.push(chosen);
        lastCoord = chosen.coord || lastCoord;
        const durMatch = (chosen.duration || "1h").match(/([\d.]+)\s*h/i);
        const durMins = durMatch ? Math.round(parseFloat(durMatch[1]) * 60) : 60;
        currentTime = Math.max(currentTime + durMins, timeToMins(chosen.time) + durMins);
        remaining.splice(bestIdx, 1);
    }
    return result;
}

// ── Export Helpers ────────────────────────────────────────────────────────────
function exportToGoogleMaps(acts, startCoord, city) {
    const validActs = acts.filter(a => !a.removed && a.coord);
    if (!validActs.length) return;
    const origin = startCoord ? `${startCoord[0]},${startCoord[1]}` : `${validActs[0].coord[0]},${validActs[0].coord[1]}`;
    const dest = validActs[validActs.length - 1];
    const destination = `${dest.coord[0]},${dest.coord[1]}`;
    const waypoints = validActs.slice(0, -1).map(a => `${a.coord[0]},${a.coord[1]}`).join("|");
    const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ""}&travelmode=walking`;
    window.open(url, "_blank");
}

function exportToAppleMaps(acts, city) {
    const validActs = acts.filter(a => !a.removed && a.coord).slice(0, 9);
    if (!validActs.length) return;
    // Apple Maps supports saddr + daddr for simple routes
    const first = validActs[0];
    const last = validActs[validActs.length - 1];
    const url = `https://maps.apple.com/?saddr=${first.coord[0]},${first.coord[1]}&daddr=${last.coord[0]},${last.coord[1]}&dirflg=w`;
    window.open(url, "_blank");
}

// ═════════════════════════════════════════════════════════════════════════════
//  OSM EXPLORE MAP COMPONENT
// ═════════════════════════════════════════════════════════════════════════════
function ExploreMap({ itinerary, activeDay, onDayChange }) {
    const mapRef = useRef(null);
    const mapInstanceRef = useRef(null);
    const markersRef = useRef([]);
    const polylinesRef = useRef([]);
    const [showAllDays, setShowAllDays] = useState(false);
    const [routeLoading, setRouteLoading] = useState(false);
    const [transport, setTransport] = useState("foot");

    // Dynamically load Leaflet
    useEffect(() => {
        if (window.L) return;
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        document.head.appendChild(link);
        const script = document.createElement("script");
        script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
        script.onload = () => initializeMap();
        document.head.appendChild(script);
    }, []);

    function initializeMap() {
        if (!mapRef.current || mapInstanceRef.current) return;
        const L = window.L;
        const map = L.map(mapRef.current, {
            center: [51.5074, -0.1278],
            zoom: 12,
            zoomControl: true,
        });
        L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
            attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>',
            subdomains: 'abcd',
            maxZoom: 20,
            className: 'voyager-map-tiles'
        }).addTo(map);

        // Pan to center the popup box vertically when opened
        map.on('popupopen', (e) => {
            const popup = e.popup;
            setTimeout(() => {
                const container = popup.getElement();
                if (container) {
                    const height = container.offsetHeight;
                    const point = map.project(popup.getLatLng());
                    // 20px is an estimate for the popup tail and pin height
                    point.y -= (height / 2) + 20;
                    map.panTo(map.unproject(point), { animate: true });
                }
            }, 50);
        });

        mapInstanceRef.current = map;
    }

    useEffect(() => {
        if (!window.L) {
            const timer = setInterval(() => { if (window.L) { clearInterval(timer); initializeMap(); updateMap(); } }, 200);
            return () => clearInterval(timer);
        } else {
            if (!mapInstanceRef.current) initializeMap();
            updateMap();
        }
    }, [itinerary, activeDay, showAllDays]);

    async function updateMap() {
        const L = window.L;
        if (!L || !mapInstanceRef.current || !itinerary) return;
        const map = mapInstanceRef.current;

        // Clear old markers and polylines
        markersRef.current.forEach(m => map.removeLayer(m));
        polylinesRef.current.forEach(p => map.removeLayer(p));
        markersRef.current = [];
        polylinesRef.current = [];

        const daysToRender = showAllDays ? itinerary.days.map((_, i) => i) : [activeDay];
        const allCoords = [];

        // Home marker
        if (itinerary.accommodationCoord) {
            const homeIcon = L.divIcon({
                html: `<div style="width:32px;height:32px;background:#fff;border:3px solid #333;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:14px;box-shadow:0 2px 8px rgba(0,0,0,0.3)">🏨</div>`,
                className: "",
                iconSize: [32, 32],
                iconAnchor: [16, 16],
            });
            const hm = L.marker(itinerary.accommodationCoord, { icon: homeIcon })
                .bindPopup(`<b>🏨 ${itinerary.accommodation || "Starting Point"}</b><br>Your starting point`)
                .addTo(map);
            markersRef.current.push(hm);
            allCoords.push(itinerary.accommodationCoord);
        }

        for (const di of daysToRender) {
            const col = DAY_COLORS[di % DAY_COLORS.length];
            const acts = (itinerary.days[di] || []).filter(a => !a.removed && a.coord);

            acts.forEach((act, idx) => {
                allCoords.push(act.coord);
                const n = idx + 1;
                const pinIcon = L.divIcon({
                    html: `<div style="position:relative;width:34px;height:42px">
            <svg xmlns="http://www.w3.org/2000/svg" width="34" height="42" viewBox="0 0 36 44">
              <path d="M18 0C8.059 0 0 8.059 0 18c0 13.5 18 26 18 26S36 31.5 36 18C36 8.059 27.941 0 18 0z" fill="${col}"/>
              <circle cx="18" cy="18" r="10" fill="rgba(0,0,0,0.2)"/>
              <text x="18" y="23" text-anchor="middle" font-size="${n >= 10 ? 9 : 11}" font-weight="800" font-family="sans-serif" fill="white">${n}</text>
            </svg>
          </div>`,
                    className: "",
                    iconSize: [34, 42],
                    iconAnchor: [17, 42],
                    popupAnchor: [0, -42],
                });
                const marker = L.marker(act.coord, { icon: pinIcon })
                    .bindPopup(`
            <div style="font-family:DM Sans,system-ui,sans-serif;min-width:180px">
              <div style="font-weight:700;font-size:13px;margin-bottom:4px">${typeIcon(act.type)} ${act.name}</div>
              <div style="font-size:11px;color:#666;margin-bottom:4px">${act.time} · ${act.duration} · ${act.cost}</div>
              <div style="font-size:11px;color:#444;line-height:1.4">${act.desc || ""}</div>
              <div style="margin-top:6px;display:flex;gap:4px;flex-wrap:wrap">
                <span style="background:${col};color:white;font-size:10px;padding:2px 7px;border-radius:20px;font-weight:700">Day ${di + 1}</span>
                ${act.locked ? `<span style="background:#4f9cf9;color:white;font-size:10px;padding:2px 7px;border-radius:20px;font-weight:700">🔒 Locked</span>` : ""}
              </div>
            </div>
          `)
                    .addTo(map);
                marker._voyagerId = act.id;
                markersRef.current.push(marker);
            });

            // Draw route polyline
            if (acts.length > 1) {
                const coords = acts.map(a => a.coord);
                const pl = L.polyline(coords, {
                    color: col,
                    weight: showAllDays && di !== activeDay ? 2 : 4,
                    opacity: showAllDays && di !== activeDay ? 0.45 : 0.85,
                    dashArray: showAllDays && di !== activeDay ? "6,6" : null,
                }).addTo(map);
                polylinesRef.current.push(pl);
            }
        }

        if (allCoords.length > 0) {
            map.fitBounds(L.latLngBounds(allCoords), { padding: [40, 40] });
        }
    }

    const focusActivity = (id) => {
        const marker = markersRef.current.find(m => m._voyagerId === id);
        if (marker) {
            marker.openPopup();
        }
    };

    async function recalculateRoute() {
        if (!itinerary || !window.L) return;
        setRouteLoading(true);
        const L = window.L;
        const map = mapInstanceRef.current;

        // Remove old polylines
        polylinesRef.current.forEach(p => map.removeLayer(p));
        polylinesRef.current = [];

        const daysToRender = showAllDays ? itinerary.days.map((_, i) => i) : [activeDay];
        const osrmProfile = transport === "foot" ? "foot" : transport === "bike" ? "bike" : "car";

        for (const di of daysToRender) {
            const col = DAY_COLORS[di % DAY_COLORS.length];
            const acts = (itinerary.days[di] || []).filter(a => !a.removed && a.coord);
            if (acts.length < 2) continue;
            const coords = itinerary.accommodationCoord
                ? [itinerary.accommodationCoord, ...acts.map(a => a.coord)]
                : acts.map(a => a.coord);
            const routeCoords = await fetchOSRMRoute(coords, osrmProfile);
            if (routeCoords) {
                const pl = L.polyline(routeCoords, {
                    color: col, weight: 4, opacity: 0.85,
                }).addTo(map);
                polylinesRef.current.push(pl);
            }
        }
        setRouteLoading(false);
    }

    const currentActs = itinerary
        ? (showAllDays
            ? itinerary.days.flatMap((d, di) => d.filter(a => !a.removed).map(a => ({ ...a, _day: di })))
            : (itinerary.days[activeDay] || []).filter(a => !a.removed))
        : [];

    const dayDistance = itinerary ? itinerary.days.map((acts, di) => {
        const visible = acts.filter(a => !a.removed && a.coord);
        let km = 0;
        const chain = itinerary.accommodationCoord ? [{ coord: itinerary.accommodationCoord }, ...visible] : visible;
        for (let i = 1; i < chain.length; i++) {
            const d = haversine(chain[i - 1].coord, chain[i].coord);
            if (d) km += d;
        }
        return km;
    }) : [];

    return (
        <div style={{ flex: 1, display: "flex", position: "relative", overflow: "hidden" }}>
            {/* Left side: Map and its absolute overlays */}
            <div style={{ flex: 1, position: "relative", display: "flex", flexDirection: "column" }}>
                {itinerary ? (
                    <>
                        {/* Map */}
                        <div ref={mapRef} style={{ flex: 1, background: "#0a0f1e" }} />

                        {/* Day switcher (centered over map) */}
                        <div style={{
                            position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)",
                            zIndex: 1000, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap",
                            background: "rgba(10,15,30,0.93)", border: "1px solid rgba(255,255,255,0.1)",
                            borderRadius: 14, padding: "7px 12px", backdropFilter: "blur(14px)",
                            boxShadow: "0 4px 24px rgba(0,0,0,0.5)", maxWidth: "calc(100% - 40px)",
                        }}>
                            {itinerary.days.map((_, i) => (
                                <button key={i} onClick={() => { onDayChange(i); setShowAllDays(false); }} style={{
                                    padding: "5px 13px", borderRadius: 8, border: "none", cursor: "pointer",
                                    background: activeDay === i && !showAllDays ? DAY_COLORS[i % DAY_COLORS.length] : "rgba(255,255,255,0.08)",
                                    color: activeDay === i && !showAllDays ? "#0a0f1e" : "#9ca3af",
                                    fontFamily: "inherit", fontSize: 12, fontWeight: 700, transition: "all .15s",
                                }}>
                                    Day {i + 1}
                                    {dayDistance[i] > 0 && <span style={{ fontSize: 10, fontWeight: 400, marginLeft: 4, opacity: 0.8 }}>{dayDistance[i].toFixed(1)}km</span>}
                                </button>
                            ))}
                            {itinerary.days.length > 1 && (
                                <button onClick={() => setShowAllDays(v => !v)} style={{
                                    padding: "5px 13px", borderRadius: 8, cursor: "pointer",
                                    border: `1px solid ${showAllDays ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.12)"}`,
                                    background: showAllDays ? "rgba(255,255,255,0.14)" : "transparent",
                                    color: showAllDays ? "#f0ede8" : "#9ca3af",
                                    fontFamily: "inherit", fontSize: 12, transition: "all .15s",
                                }}>All Days</button>
                            )}
                        </div>

                        {/* Export + Route Controls */}
                        <div style={{
                            position: "absolute", bottom: 18, left: 18, zIndex: 1000,
                            display: "flex", gap: 8, flexWrap: "wrap",
                        }}>
                            <button onClick={recalculateRoute} disabled={routeLoading} style={{
                                background: "rgba(10,15,30,0.92)", border: "1px solid rgba(255,255,255,0.15)",
                                color: "#f0ede8", padding: "7px 14px", borderRadius: 10, cursor: "pointer",
                                fontFamily: "inherit", fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", gap: 6,
                            }}>
                                {routeLoading ? "⏳" : "🔄"} {routeLoading ? "Routing…" : "Recalculate Route"}
                            </button>
                            <button onClick={() => exportToGoogleMaps(
                                showAllDays ? itinerary.days.flat() : itinerary.days[activeDay],
                                itinerary.accommodationCoord, itinerary.city
                            )} style={{
                                background: "rgba(10,15,30,0.92)", border: "1px solid rgba(255,255,255,0.15)",
                                color: "#6aabff", padding: "7px 14px", borderRadius: 10, cursor: "pointer",
                                fontFamily: "inherit", fontSize: 12, fontWeight: 600,
                            }}>
                                🗺️ Google Maps
                            </button>
                        </div>
                    </>
                ) : (
                    <div style={{
                        flex: 1,
                        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
                        background: "#0a0f1e",
                        gap: 14, padding: 40, textAlign: "center",
                    }}>
                        <div style={{ fontSize: 54 }}>🗺️</div>
                        <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, color: "#f0ede8" }}>Start in the Plan tab</div>
                        <div style={{ fontSize: 13, color: "#6b7280", maxWidth: 270, lineHeight: 1.7 }}>
                            Generate an AI itinerary and come back to see every stop pinned on the map with your optimised route.
                        </div>
                    </div>
                )}
            </div>

            {/* Right side: Panel */}
            <div style={{
                width: 280,
                background: "rgba(10,15,30,0.95)", borderLeft: "1px solid rgba(255,255,255,0.07)",
                backdropFilter: "blur(20px)", zIndex: 5, display: "flex", flexDirection: "column", flexShrink: 0
            }} className="voy-panel">
                <div style={{ padding: "15px 15px 11px", borderBottom: "1px solid rgba(255,255,255,0.07)", flexShrink: 0 }}>
                    <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 15, color: "#f0ede8", marginBottom: 2 }}>
                        {itinerary ? `📍 ${itinerary.city}` : "Explore"}
                    </div>
                    <div style={{ fontSize: 11, color: "#6b7280" }}>
                        {itinerary
                            ? showAllDays
                                ? `All days · ${itinerary.days.reduce((s, d) => s + d.filter(a => !a.removed).length, 0)} stops · ${dayDistance.reduce((s, d) => s + d, 0).toFixed(1)} km total`
                                : `Day ${activeDay + 1} · ${currentActs.length} stops · ${dayDistance[activeDay]?.toFixed(1) ?? 0} km`
                            : "Generate an itinerary to map it"}
                    </div>
                    {itinerary && showAllDays && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "5px 10px", marginTop: 7 }}>
                            {itinerary.days.map((_, i) => (
                                <div key={i} style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "#9ca3af" }}>
                                    <div style={{ width: 9, height: 9, borderRadius: "50%", background: DAY_COLORS[i % DAY_COLORS.length] }} />
                                    Day {i + 1} · {dayDistance[i]?.toFixed(1)}km
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div style={{ flex: 1, overflowY: "auto" }} className="voy-list">
                    {itinerary
                        ? (showAllDays
                            ? itinerary.days.map((_, di) => ({ di, acts: itinerary.days[di].filter(a => !a.removed) }))
                            : [{ di: activeDay, acts: (itinerary.days[activeDay] || []).filter(a => !a.removed) }]
                        ).map(({ di, acts }) => {
                            const col = DAY_COLORS[di % DAY_COLORS.length];
                            return (
                                <div key={di}>
                                    {showAllDays && (
                                        <div style={{ padding: "9px 14px 3px", fontSize: 10, letterSpacing: "1.5px", textTransform: "uppercase", color: col, fontWeight: 700, borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                                            Day {di + 1}
                                        </div>
                                    )}
                                    {itinerary.accommodation && (
                                        <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "8px 14px", borderBottom: "1px solid rgba(255,255,255,0.04)", opacity: 0.6 }}>
                                            <div style={{ width: 24, height: 24, borderRadius: "50%", background: "rgba(255,255,255,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, flexShrink: 0 }}>🏨</div>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <div style={{ fontSize: 12, fontWeight: 600, color: "#f0ede8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Start: {itinerary.accommodation}</div>
                                                <div style={{ fontSize: 11, color: "#6b7280" }}>Starting point</div>
                                            </div>
                                        </div>
                                    )}
                                    {acts.map((act, idx) => {
                                        const prevCoord = idx === 0 ? itinerary.accommodationCoord : acts[idx - 1]?.coord;
                                        const dist = haversine(prevCoord, act.coord);
                                        return (
                                            <div key={act.id} onClick={() => focusActivity(act.id)} style={{
                                                display: "flex", alignItems: "flex-start", gap: 9, padding: "10px 14px",
                                                borderBottom: "1px solid rgba(255,255,255,0.04)", cursor: "pointer",
                                            }}>
                                                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", flexShrink: 0 }}>
                                                    <div style={{ width: 24, height: 24, borderRadius: "50%", background: act.locked ? "#4f9cf9" : col, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 800, color: "#0a0f1e" }}>{idx + 1}</div>
                                                    {dist != null && (
                                                        <div style={{ fontSize: 9, color: "#6b7280", marginTop: 3, textAlign: "center", lineHeight: 1.2 }}>
                                                            ↕ {dist < 1 ? `${(dist * 1000).toFixed(0)}m` : `${dist.toFixed(1)}km`}
                                                        </div>
                                                    )}
                                                </div>
                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                    <div style={{ fontSize: 12, fontWeight: 600, color: "#f0ede8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                                        {typeIcon(act.type)} {act.name}
                                                    </div>
                                                    <div style={{ fontSize: 11, color: "#6b7280", marginTop: 2, display: "flex", gap: 7 }}>
                                                        <span>{act.time}</span><span>{act.cost}</span>
                                                        {act.locked && <span style={{ color: "#4f9cf9" }}>🔒</span>}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            );
                        })
                        : (
                            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 12, padding: 20, textAlign: "center" }}>
                                <div style={{ fontSize: 38, opacity: 0.25 }}>🗺️</div>
                                <div style={{ fontSize: 12, color: "#6b7280", lineHeight: 1.6 }}>Generate an itinerary in the Plan tab to see your route mapped here.</div>
                            </div>
                        )}
                </div>
            </div>

            <style>{`
        .voy-list::-webkit-scrollbar{width:3px}
        .voy-list::-webkit-scrollbar-thumb{background:rgba(255,255,255,0.1);border-radius:2px}
        .voyager-map-tiles { filter: brightness(2.5) contrast(1.1) saturate(0.85); }
        @media(max-width:700px){.voy-panel{display:none!important}}
        .leaflet-popup-content-wrapper{border-radius:12px!important;box-shadow:0 6px 24px rgba(0,0,0,0.18)!important}
        .leaflet-popup-content{margin:12px 14px!important}
      `}</style>
        </div>
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  MAIN APP
// ═════════════════════════════════════════════════════════════════════════════
// Helper to convert "12:00 PM" to "12:00" (24h) for input type="time"
function displayTimeTo24h(t = "") {
    const m = t.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!m) return "12:00";
    let h = parseInt(m[1]), mn = m[2], period = m[3].toUpperCase();
    if (period === "PM" && h !== 12) h += 12;
    if (period === "AM" && h === 12) h = 0;
    return `${h.toString().padStart(2, '0')}:${mn}`;
}

// Helper to convert "12:00" (24h) to "12:00 PM" for display
function h24ToDisplay(t = "") {
    const [h24, m] = t.split(":");
    let h = parseInt(h24);
    const period = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return `${h}:${m} ${period}`;
}

export default function TravelPlanner() {
    const [activeTab, setActiveTab] = useState("plan");
    const [destination, setDestination] = useState("");
    const [accommodation, setAccommodation] = useState("");
    const [startDate, setStartDate] = useState("");
    const [endDate, setEndDate] = useState("");
    const [budget, setBudget] = useState("mid");
    const [transport, setTransport] = useState("walk");
    const [interests, setInterests] = useState([]);
    const [itinerary, setItinerary] = useState(null);
    const [loading, setLoading] = useState(false);
    const [geocoding, setGeocoding] = useState(false);
    const [activeDay, setActiveDay] = useState(0);
    const [showShare, setShowShare] = useState(false);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [aiLoading, setAiLoading] = useState(false);
    const [showManualAdd, setShowManualAdd] = useState(false);
    const [deleteTarget, setDeleteTarget] = useState(null);
    const [editingCost, setEditingCost] = useState(null);
    const [editingTime, setEditingTime] = useState(null);
    const [manualForm, setManualForm] = useState({
        name: "", duration: "1h", cost: "", indoor: true, type: "museum", time: "12:00", desc: ""
    });

    const toggleInterest = i => setInterests(p => p.includes(i) ? p.filter(x => x !== i) : [...p, i]);
    const toggleLock = (di, id) => setItinerary(p => { const d = [...p.days]; d[di] = d[di].map(a => a.id === id ? { ...a, locked: !a.locked } : a); return { ...p, days: d }; });
    const toggleComplete = (di, id) => setItinerary(p => { const d = [...p.days]; d[di] = d[di].map(a => a.id === id ? { ...a, completed: !a.completed } : a); return { ...p, days: d }; });
    const removeAct = (di, id) => setItinerary(p => { const d = [...p.days]; d[di] = d[di].filter(a => a.id !== id); return { ...p, days: d }; });

    const updateCost = (di, id, val) => {
        const num = parseFloat(val);
        let newCost = "Free";
        if (!isNaN(num) && num > 0) {
            // Remove trailing .00 if it's a whole number, otherwise keep 2 decimals
            newCost = `€${num % 1 === 0 ? num : num.toFixed(2)}`;
        }
        setItinerary(p => {
            const d = [...p.days];
            d[di] = d[di].map(a => a.id === id ? { ...a, cost: newCost } : a);
            return { ...p, days: d };
        });
        setEditingCost(null);
    };

    const updateTime = (di, id, val) => {
        const newDisplayTime = h24ToDisplay(val);
        setItinerary(p => {
            const d = [...p.days];
            const updated = d[di].map(a => a.id === id ? { ...a, time: newDisplayTime } : a);
            // Re-sort activities by time
            d[di] = updated.sort((a, b) => timeToMins(a.time) - timeToMins(b.time));
            return { ...p, days: d };
        });
        setEditingTime(null);
    };

    const handleManualAdd = async () => {
        if (!manualForm.name.trim() || !itinerary) return;
        setAiLoading(true);
        const coord = await geocodeAddress(`${manualForm.name}, ${itinerary.city}`);

        // Format cost using the same rules as updateCost
        const numCost = parseFloat(manualForm.cost);
        const formattedCost = (isNaN(numCost) || numCost <= 0) ? "Free" : `€${numCost % 1 === 0 ? numCost : numCost.toFixed(2)}`;

        const newAct = {
            id: Date.now(),
            ...manualForm,
            cost: formattedCost,
            time: h24ToDisplay(manualForm.time),
            coord
        };
        setItinerary(p => {
            const d = [...p.days];
            const updated = [...d[activeDay], newAct];
            d[activeDay] = updated.sort((a, b) => timeToMins(a.time) - timeToMins(b.time));
            return { ...p, days: d };
        });
        setAiLoading(false);
        setShowManualAdd(false);
        setManualForm({ name: "", duration: "1h", cost: "", indoor: true, type: "museum", time: "12:00", desc: "" });
    };

    async function geocodeItinerary(raw, accomm) {
        setGeocoding(true);
        const startQuery = accomm ? `${accomm}, ${raw.city}` : raw.city;
        const accommCoord = await geocodeAddress(startQuery);
        const geocodedDays = [];
        for (let di = 0; di < raw.days.length; di++) {
            const geocodedActs = [];
            for (const act of raw.days[di]) {
                const coord = await geocodeAddress(`${act.name}, ${raw.city}`);
                geocodedActs.push({ ...act, coord });
            }
            const optimised = optimiseRoute(geocodedActs, accommCoord);
            geocodedDays.push(optimised);
        }
        setGeocoding(false);
        return { ...raw, accommodation: accomm, accommodationCoord: accommCoord, days: geocodedDays };
    }

    const generateItinerary = async () => {
        if (!destination.trim()) return;
        setLoading(true); setItinerary(null);
        const numDays = (startDate && endDate)
            ? Math.max(1, Math.min(7, Math.round((new Date(endDate) - new Date(startDate)) / 86400000)))
            : 1;

        try {
            const res = {
                json: async () => {
                    const result = await model.generateContent(
                        //const res = await fetch("https://api.anthropic.com/v1/messages", {
                        //    method: "POST",
                        //    headers: { "Content-Type": "application/json" },
                        //    body: JSON.stringify({
                        //        model: "claude-sonnet-4-20250514",
                        //        max_tokens: 4000,
                        //        messages: [{
                        //            role: "user",
                        //            content: 
                        `Create a ${numDays}-day travel itinerary for ${destination}.
${accommodation ? `Starting from: ${accommodation}` : ""}
Interests: ${interests.length ? interests.join(", ") : "general sightseeing"}
Transport: ${transport}, Budget: ${budget}

Rules:
- Each activity must have a realistic, specific time (e.g. "9:00 AM") considering opening hours
- Include meal times (breakfast ~8-9 AM, lunch ~12-1 PM, dinner ~7-8 PM)
- Space activities realistically with travel time between them

Return ONLY valid JSON (no markdown, no explanation):
{"city":"${destination}","days":[[...], ...]}

Each activity object must have exactly these fields:
{
  "id": <unique number>,
  "time": "9:00 AM",
  "name": "<Specific name of the landmark, museum, or venue. E.g. 'The British Museum' instead of 'Museum'. For meals, suggest a real, popular restaurant name.>",
  "type": "<museum|park|food|local-food|nightlife|hidden-gem|arts>",
  "duration": "1.5h",
  "cost": "€15",
  "indoor": true,
  "desc": "1-2 sentence description"
}

${numDays > 1 ? `Generate exactly ${numDays} days with 5-7 activities each.` : "Generate 5-7 activities."}`
                    );

                    return {
                        content: [
                            {
                                text: result.response.text()
                            }
                        ]
                    };
                }
            };
            const data = await res.json();
            const txt = data.content.map(c => c.text || "").join("").replace(/```json|```/g, "").trim();
            const raw = JSON.parse(txt);
            setLoading(false);
            const final = await geocodeItinerary(raw, accommodation);
            setItinerary(final);
        } catch (err) {
            console.error(err);
            setLoading(false);
        }
        setActiveDay(0); setSidebarOpen(false);
    };

    const regenerate = async () => {
        if (!itinerary) return; setLoading(true);
        const locked = itinerary.days[activeDay].filter(a => a.locked);
        try {
            const res = {
                json: async () => {
                    const result = await model.generateContent(
                        //const res = await fetch("https://api.anthropic.com/v1/messages", {
                        //    method: "POST",
                        //    headers: { "Content-Type": "application/json" },
                        //    body: JSON.stringify({
                        //        model: "claude-sonnet-4-20250514",
                        //        max_tokens: 1500,
                        //        messages: [{
                        //            role: "user",
                        //            content: 
                        `Regenerate Day ${activeDay + 1} itinerary for ${itinerary.city}.
${locked.length ? `Locked activities (keep exact times): ${locked.map(a => `${a.name} at ${a.time}`).join(", ")}` : ""}
Interests: ${interests.join(", ")}, Transport: ${transport}, Budget: ${budget}
Starting from: ${itinerary.accommodation || itinerary.city}

Return ONLY a JSON array (no markdown): [{id,time,name,type,duration,cost,indoor,desc}]`
                    );

                    return {
                        content: [
                            {
                                text: result.response.text()
                            }
                        ]
                    };
                }
            };
            const data = await res.json();
            const txt = data.content.map(c => c.text || "").join("").replace(/```json|```/g, "").trim();
            const parsed = JSON.parse(txt);
            const merged = [...locked, ...parsed.filter(a => !locked.find(l => l.name === a.name))];
            setGeocoding(true);
            const geocoded = [];
            for (const act of merged) {
                if (act.coord) { geocoded.push(act); continue; }
                const coord = await geocodeAddress(`${act.name}, ${itinerary.city}`);
                geocoded.push({ ...act, coord });
            }
            setGeocoding(false);
            const optimised = optimiseRoute(geocoded, itinerary.accommodationCoord);
            setItinerary(p => { const d = [...p.days]; d[activeDay] = optimised; return { ...p, days: d }; });
        } catch {
            setItinerary(p => {
                const d = [...p.days];
                const lk = d[activeDay].filter(a => a.locked);
                d[activeDay] = [...lk, ...d[activeDay].filter(a => !a.locked).sort(() => Math.random() - 0.5)];
                return { ...p, days: d };
            });
        }
        setLoading(false);
    };

    const currentDay = itinerary?.days?.[activeDay] || [];
    const totalCost = currentDay.filter(a => !a.removed).reduce((s, a) => { const m = a.cost?.match(/[\d.]+/); return s + (m ? +m[0] : 0); }, 0);

    const css = `
    ${GOOGLE_FONTS}
    *, *::before, *::after { box-sizing:border-box; margin:0; padding:0; }
    html, body { height:100%; overflow: hidden; }
    body { font-family:'DM Sans',sans-serif; background:#0a0f1e; color:#f0ede8; }
    :root { --bg:#0a0f1e;--sur:#111827;--sur2:#1a2235;--acc:#f5a623;--acc2:#e8673c;--blue:#4f9cf9;--grn:#34d399;--mut:#6b7280;--bdr:rgba(255,255,255,0.07);--txt:#f0ede8;--txt2:#9ca3af; }
    .app { height:100vh; height:100dvh; display:flex; flex-direction:column; overflow:hidden; }
    .hdr { background:linear-gradient(135deg,#0a0f1e,#111827,#0d1b2a); padding:14px 22px 0; border-bottom:1px solid var(--bdr); flex-shrink:0; }
    .hdr-top { display:flex; align-items:center; justify-content:space-between; margin-bottom:13px; }
    .logo { display:flex; align-items:center; gap:9px; }
    .logo-ic { width:32px;height:32px;background:linear-gradient(135deg,var(--acc),var(--acc2));border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:16px; }
    .logo-tx { font-family:'Playfair Display',serif;font-size:18px;font-weight:700; }
    .logo-sb { font-size:10px;color:var(--mut);letter-spacing:1px;text-transform:uppercase; }
    .hdr-btns { display:flex;gap:7px; }
    .btn-g { background:transparent;border:1px solid var(--bdr);color:var(--txt2);padding:6px 13px;border-radius:8px;cursor:pointer;font-size:12px;font-family:inherit;transition:all .2s; }
    .btn-g:hover { border-color:var(--acc);color:var(--acc); }
    .btn-p { background:linear-gradient(135deg,var(--acc),var(--acc2));border:none;color:#0a0f1e;padding:6px 14px;border-radius:8px;cursor:pointer;font-size:12px;font-weight:700;font-family:inherit;transition:all .2s; }
    .btn-p:hover { opacity:.9;transform:translateY(-1px); }
    .tabs { display:flex; }
    .tab { padding:10px 17px;background:transparent;border:none;color:var(--mut);font-size:13px;font-family:inherit;cursor:pointer;border-bottom:2px solid transparent;transition:all .2s;white-space:nowrap; }
    .tab.on { color:var(--acc);border-bottom-color:var(--acc); }
    .tab:hover:not(.on) { color:var(--txt); }
    .body { flex:1; overflow:hidden; display:flex; }
    .plan { display:flex; flex:1; overflow:hidden; }
    .side { width:308px;min-width:268px;background:var(--sur);border-right:1px solid var(--bdr);overflow-y:auto;padding:15px;flex-shrink:0; }
    .side::-webkit-scrollbar{width:3px}.side::-webkit-scrollbar-thumb{background:var(--bdr)}
    .lbl { font-size:10px;letter-spacing:1.5px;text-transform:uppercase;color:var(--mut);margin-bottom:7px;margin-top:15px; }
    .lbl:first-child{margin-top:0}
    .ig { position:relative;margin-bottom:7px; }
    .ig span { position:absolute;left:10px;top:50%;transform:translateY(-50%);font-size:13px;pointer-events:none; }
    .inp { width:100%;background:var(--sur2);border:1px solid var(--bdr);color:var(--txt);padding:8px 10px 8px 32px;border-radius:9px;font-size:13px;font-family:inherit;outline:none;transition:border .2s; }
    .inp:focus{border-color:var(--acc)}.inp::placeholder{color:var(--mut)}.inp.ni{padding:8px 10px;font-size:13px;position:relative;text-align:center;min-width:0}
    /* Show placeholder for type="date" when empty and centered */
    .inp.ni:not(:focus):not(:valid)::before { content: attr(placeholder); color: var(--mut); position: absolute; left: 0; right: 0; top: 50%; transform: translateY(-50%); pointer-events: none; text-align: center; }
    .dr{display:grid;grid-template-columns:1fr 1fr;gap:6px}
    .cg{display:flex;flex-wrap:wrap;gap:5px}
    .chip{padding:5px 10px;border-radius:20px;border:1px solid var(--bdr);background:transparent;color:var(--txt2);font-size:12px;cursor:pointer;font-family:inherit;transition:all .15s}
    .chip.on{background:var(--acc);border-color:var(--acc);color:#0a0f1e;font-weight:600}
    .chip:hover:not(.on){border-color:var(--acc);color:var(--acc)}
    .row{display:flex;gap:6px}
    .tbtn{flex:1;padding:7px 4px;border-radius:9px;border:1px solid var(--bdr);background:transparent;color:var(--txt2);font-size:12px;cursor:pointer;font-family:inherit;text-align:center;transition:all .15s}
    .tbtn.on{border-color:var(--blue);background:rgba(79,156,249,.12);color:var(--blue)}
    .bbtn{flex:1;padding:7px 4px;border-radius:9px;border:1px solid var(--bdr);background:transparent;color:var(--txt2);font-size:11px;cursor:pointer;font-family:inherit;text-align:center;transition:all .15s}
    .bbtn.on{border-color:var(--grn);background:rgba(52,211,153,.12);color:var(--grn)}
    .genbtn{width:100%;margin-top:15px;padding:12px;background:linear-gradient(135deg,var(--acc),var(--acc2));border:none;border-radius:10px;color:#0a0f1e;font-size:14px;font-weight:700;font-family:inherit;cursor:pointer;transition:all .2s;display:flex;align-items:center;justify-content:center;gap:7px}
    .genbtn:hover{transform:translateY(-2px);box-shadow:0 8px 24px rgba(245,166,35,.3)}.genbtn:disabled{opacity:.6;cursor:not-allowed;transform:none}
    .itin{flex:1;overflow:hidden;display:flex;flex-direction:column}
    .itin-h{padding:12px 20px;border-bottom:1px solid var(--bdr);display:flex;align-items:center;justify-content:space-between;flex-shrink:0}
    .itin-t{font-family:'Playfair Display',serif;font-size:19px;font-weight:600}
    .itin-m{font-size:12px;color:var(--mut);margin-top:2px}
    .wx{display:flex;flex-wrap:wrap;gap:7px;padding:9px 20px;background:var(--sur2);border-bottom:1px solid var(--bdr);flex-shrink:0}
    .wxd{display:flex;align-items:center;gap:6px;padding:5px 10px;background:var(--sur);border-radius:7px;border:1px solid var(--bdr);white-space:nowrap;flex-shrink:0}
    .stb{display:flex;flex-wrap:wrap;gap:16px;padding:7px 20px;border-bottom:1px solid var(--bdr);flex-shrink:0}
    .st{display:flex;align-items:center;gap:5px;white-space:nowrap;font-size:12px}
    .dtabs{display:flex;flex-wrap:wrap;gap:5px;padding:10px 20px 0;border-bottom:1px solid var(--bdr);flex-shrink:0}
    .dtab{padding:7px 13px;border-radius:8px 8px 0 0;border:1px solid var(--bdr);border-bottom:none;background:var(--sur2);color:var(--txt2);font-size:13px;cursor:pointer;font-family:inherit;transition:all .2s;white-space:nowrap}
    .dtab.on{background:var(--sur);color:var(--txt);border-bottom-color:var(--sur);margin-bottom:-1px}
    .leg{display:flex;gap:12px;padding:0 20px 8px;flex-shrink:0}
    .li{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--txt2)}
    .ld{width:8px;height:8px;border-radius:50%}
    .scr{flex:1;overflow-y:auto;padding:15px 20px}
    .scr::-webkit-scrollbar{width:3px}.scr::-webkit-scrollbar-thumb{background:var(--bdr)}
    .tl{position:relative}
    .tl::before{content:'';position:absolute;left:23px;top:26px;bottom:26px;width:1px;background:linear-gradient(to bottom,var(--acc),transparent);opacity:.3}
    .act{display:flex;gap:12px;margin-bottom:10px;animation:si .3s ease forwards}
    @keyframes si{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}
    .dot-c{display:flex;flex-direction:column;align-items:center;padding-top:11px;flex-shrink:0}
    .dot{width:13px;height:13px;border-radius:50%;border:2px solid;flex-shrink:0}
    .dot.lk{background:rgba(79,156,249,.3);border-color:var(--blue)}
    .dot.fl{background:rgba(52,211,153,.3);border-color:var(--grn)}
    .dot.cp{background:var(--grn);border-color:var(--grn)}
    .dot.rm{background:rgba(107,114,128,.3);border-color:var(--mut)}
    .card{flex:1;background:var(--sur2);border:1px solid var(--bdr);border-radius:11px;padding:10px 12px;transition:all .2s}
    .card:hover{border-color:rgba(255,255,255,.12)}
    .card.lk{border-left:3px solid var(--blue)}.card.fl{border-left:3px solid var(--grn)}.card.cp{border-left:3px solid var(--grn);opacity:.6;text-decoration:line-through}.card.rm{opacity:.4}
    .ctop{display:flex;align-items:flex-start;justify-content:space-between;gap:7px}
    .ctime{font-size:12px;color:var(--acc);font-weight:600;flex-shrink:0}
    .cname{font-size:13px;font-weight:600;flex:1}
    .cbts{display:flex;gap:3px;flex-shrink:0}
    .ib{background:transparent;border:none;cursor:pointer;padding:3px;border-radius:5px;font-size:12px;line-height:1;transition:background .15s}
    .ib:hover{background:var(--bdr)}
    .cmeta{display:flex;gap:9px;margin-top:4px;flex-wrap:wrap;font-size:11px;color:var(--txt2)}
    .cdesc{font-size:11px;color:var(--txt2);margin-top:4px;line-height:1.5}
    .ts{display:flex;align-items:center;gap:6px;margin:2px 0 2px 25px;padding:3px 8px;background:rgba(255,255,255,.025);border-radius:6px;font-size:11px;color:var(--mut)}
    .addrow{display:flex;gap:6px;margin-bottom:10px}
    .addinp{flex:1;background:var(--sur2);border:1px dashed var(--bdr);color:var(--txt);padding:8px 10px;border-radius:9px;font-size:16px;font-family:inherit;outline:none;transition:border .2s}
    .addinp:focus{border-color:var(--acc);border-style:solid}.addinp::placeholder{color:var(--mut)}
    .addbtn{background:var(--sur2);border:1px solid var(--bdr);color:var(--acc);padding:8px 12px;border-radius:9px;cursor:pointer;font-size:16px;transition:all .15s}
    .addbtn:hover{background:rgba(245,166,35,.1)}
    .empty{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:13px;padding:40px;text-align:center}
    .et{font-family:'Playfair Display',serif;font-size:21px;color:var(--txt2)}
    .es{font-size:13px;color:var(--mut);max-width:255px;line-height:1.6}
    .ld3{display:flex;gap:5px}
    .ld2{width:7px;height:7px;border-radius:50%;background:var(--acc);animation:bo 1.2s infinite}
    .ld2:nth-child(2){animation-delay:.2s}.ld2:nth-child(3){animation-delay:.4s}
    @keyframes bo{0%,80%,100%{transform:scale(.65);opacity:.5}40%{transform:scale(1);opacity:1}}
    .mover{position:fixed;inset:0;background:rgba(0,0,0,.6);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;z-index:300;animation:fadeIn .2s ease-out}
    .modal{background:var(--sur);border:1px solid var(--bdr);border-radius:16px;padding:24px;width:380px;max-width:92vw;animation:slideUp .2s ease-out}
    @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes slideUp { from { transform: translateY(20px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
    .add-manual-btn {
        display: flex; align-items: center; justify-content: center;
        width: 48px; height: 48px; border-radius: 50%;
        background: var(--acc); color: #0a0f1e; border: none;
        font-size: 24px; font-weight: 700; cursor: pointer;
        margin: 20px auto 10px; box-shadow: 0 4px 14px rgba(245,166,35,0.4);
        transition: transform 0.2s;
    }
    .add-manual-btn:hover { transform: scale(1.1); }
    .modal-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 15px; }
    .modal-full { grid-column: span 2; }
    .modal-lbl { font-size: 11px; color: var(--mut); margin-bottom: 4px; text-transform: uppercase; }
    .fab{display:none;position:fixed;bottom:20px;left:20px;z-index:60;background:var(--sur);border:1px solid var(--bdr);color:var(--txt);width:44px;height:44px;border-radius:50%;align-items:center;justify-content:center;font-size:18px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.4)}
    @media(max-width:700px){
    .dr { grid-template-columns: 1fr; gap: 8px; }                                                                                                             
      .inp, .addinp { font-size:16px!important; padding:12px 10px 12px 36px!important; }                                                                        
      .inp.ni { font-size:16px!important; padding:12px 10px!important; min-height:44px; width: 100%; }                                                                       
      .inp.ni::before { left: 10px; top: 50%; transform: translateY(-50%); }   
      .side{display:none;width:100%;min-width:0;position:fixed;inset:0;z-index:50;overflow-y:auto;padding-bottom:80px}
      .side.open{display:block}.fab{display:flex}
      .itin-h,.wx,.stb,.scr,.dtabs,.leg{padding-left:14px;padding-right:14px}
      .scr { padding-bottom: 60px; }
      .add-manual-btn { position:fixed; bottom:20px; right:20px; margin:0; z-index:60; width:44px; height:44px; font-size:20px; }
    }
  `;

    return (
        <>
            <style>{css}</style>
            <div className="app">
                {/* Header */}
                <div className="hdr">
                    <div className="hdr-top">
                        <div className="logo">
                            <div className="logo-ic">✈️</div>
                            <div>
                                <div className="logo-tx">Voyager AI</div>
                                <div className="logo-sb">Hyper-Personalized Travel</div>
                            </div>
                        </div>
                        <div className="hdr-btns">
                            <button className="btn-p" onClick={() => setSidebarOpen(true)}>+ New Trip</button>
                        </div>
                    </div>
                    <div className="tabs">
                        {[{ id: "plan", l: "📅 Plan" }, { id: "explore", l: "🗺️ Explore" }].map(t => (
                            <button key={t.id} className={`tab ${activeTab === t.id ? "on" : ""}`} onClick={() => setActiveTab(t.id)}>{t.l}</button>
                        ))}
                    </div>
                </div>

                <div className="body">
                    {/* ── EXPLORE ── */}
                    {activeTab === "explore" && (
                        <ExploreMap itinerary={itinerary} activeDay={activeDay} onDayChange={setActiveDay} />
                    )}

                    {/* ── PLAN ── */}
                    {activeTab === "plan" && (
                        <div className="plan">
                            <div className={`side ${sidebarOpen ? "open" : ""}`}>
                                <div className="lbl">Destination</div>
                                <div className="ig"><span>📍</span>
                                    <input className="inp" placeholder="e.g. London" value={destination} onChange={e => setDestination(e.target.value)} />
                                </div>

                                <div className="lbl">Starting Destination</div>
                                <div className="ig"><span>🏨</span>
                                    <input className="inp" placeholder="Hotel / Airbnb / address" value={accommodation} onChange={e => setAccommodation(e.target.value)} />
                                </div>

                                <div className="lbl">Dates</div>
                                <div className="dr">
                                    <input type="date" className="inp ni" placeholder="Start Date" required value={startDate} onChange={e => setStartDate(e.target.value)} />
                                    <input type="date" className="inp ni" placeholder="End Date" required value={endDate} onChange={e => setEndDate(e.target.value)} />
                                </div>

                                <div className="lbl">Budget</div>
                                <div className="row">{BUDGETS.map(b => <button key={b.val} className={`bbtn ${budget === b.val ? "on" : ""}`} onClick={() => setBudget(b.val)}>{b.label}</button>)}</div>

                                <div className="lbl">Transport</div>
                                <div className="row">{TRANSPORTS.map(t => <button key={t.val} className={`tbtn ${transport === t.val ? "on" : ""}`} onClick={() => setTransport(t.val)}>{t.label}</button>)}</div>

                                <div className="lbl">Interests</div>
                                <div className="cg">{INTERESTS.map(i => <button key={i} className={`chip ${interests.includes(i) ? "on" : ""}`} onClick={() => toggleInterest(i)}>{i}</button>)}</div>

                                <button className="genbtn" onClick={generateItinerary} disabled={loading || geocoding || !destination.trim()}>
                                    {loading
                                        ? <><span>Generating…</span><div className="ld3"><div className="ld2" /><div className="ld2" /><div className="ld2" /></div></>
                                        : geocoding
                                            ? <><span>Mapping route…</span><div className="ld3"><div className="ld2" /><div className="ld2" /><div className="ld2" /></div></>
                                            : "✨ Generate AI Itinerary"}
                                </button>
                            </div>

                            {/* Itinerary panel */}
                            <div className="itin">
                                {!itinerary && !loading && !geocoding ? (
                                    <div className="empty">
                                        <div style={{ fontSize: 54, opacity: 0.35 }}>🗺️</div>
                                        <div className="et">Plan your perfect trip</div>
                                        <div className="es">Enter a destination, your starting point, and let AI generate a time-optimised itinerary with real routes on OpenStreetMap.</div>
                                        <button className="btn-p" style={{ padding: "10px 22px", fontSize: 14 }} onClick={() => setSidebarOpen(true)}>Get Started →</button>
                                    </div>
                                ) : (loading || geocoding) ? (
                                    <div className="empty">
                                        <div style={{ fontSize: 42 }}>{geocoding ? "📍" : "✈️"}</div>
                                        <div className="et">{geocoding ? "Mapping your route…" : "Crafting your itinerary…"}</div>
                                        <div className="es">{geocoding ? "Geocoding via OpenStreetMap Nominatim and optimising the route order." : "AI is planning activities, checking timing constraints, and building your day."}</div>
                                        <div className="ld3" style={{ marginTop: 8 }}><div className="ld2" /><div className="ld2" /><div className="ld2" /></div>
                                    </div>
                                ) : itinerary ? (
                                    <>
                                        <div className="itin-h">
                                            <div>
                                                <div className="itin-t">📍 {itinerary.city}</div>
                                                <div className="itin-m">
                                                    {itinerary.days.length}-day · {transport} · {budget}
                                                    {itinerary.accommodation && <span style={{ marginLeft: 8, opacity: 0.7 }}>· 🏨 {itinerary.accommodation}</span>}
                                                </div>
                                            </div>
                                            <div style={{ display: "flex", gap: 6 }}>
                                                <button className="btn-g" style={{ fontSize: 12 }} onClick={() => setActiveTab("explore")}>🗺️ Map</button>
                                                <button className="btn-g" style={{ fontSize: 12 }} onClick={regenerate} disabled={loading || geocoding}>🔄 Regen</button>
                                                <button className="btn-g" style={{ fontSize: 12 }} onClick={() => exportToGoogleMaps(currentDay, itinerary.accommodationCoord, itinerary.city)}>🔗 Google Maps</button>
                                            </div>
                                        </div>

                                        {/* IMPLEMENT LATER: Weather section
                                        <div className="wx">
                                            <div style={{ fontSize: 11, color: "var(--mut)", display: "flex", alignItems: "center", flexShrink: 0, marginRight: 4 }}>🌤️</div>
                                            {WEATHER.slice(0, itinerary.days.length).map((w, i) => (
                                                <div key={i} className="wxd">
                                                    <span style={{ fontSize: 15 }}>{w.icon}</span>
                                                    <div style={{ fontSize: 11 }}>
                                                        <div style={{ color: "var(--txt2)" }}>Day {i + 1}</div>
                                                        <div style={{ fontWeight: 600 }}>{w.temp} · {w.condition}</div>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                        */}

                                        {/* Stats */}
                                        <div className="stb">
                                            <div className="st"><span>💶</span><span style={{ color: "var(--mut)" }}>Day cost:</span><span style={{ fontWeight: 600 }}>€{totalCost}</span></div>
                                            <div className="st"><span>📍</span><span style={{ color: "var(--mut)" }}>Stops:</span><span style={{ fontWeight: 600 }}>{currentDay.filter(a => !a.removed).length}</span></div>
                                            <div className="st"><span>🔒</span><span style={{ color: "var(--mut)" }}>Locked:</span><span style={{ fontWeight: 600 }}>{currentDay.filter(a => a.locked).length}</span></div>
                                        </div>

                                        {/* Day tabs */}
                                        <div className="dtabs">
                                            {itinerary.days.map((_, i) => <button key={i} className={`dtab ${activeDay === i ? "on" : ""}`} onClick={() => setActiveDay(i)}>Day {i + 1}</button>)}
                                        </div>

                                        {/* Legend */}
                                        <div className="leg">
                                            <div className="li"><div className="ld" style={{ background: "var(--blue)" }} /> Locked</div>
                                            <div className="li"><div className="ld" style={{ background: "#254942", border: "1px solid #34d399" }} /> Flexible</div>
                                            <div className="li"><div className="ld" style={{ background: "var(--grn)" }} /> Completed</div>
                                        </div>

                                        {/* Timeline */}
                                        <div className="scr">
                                            {itinerary.accommodation && (
                                                <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", marginBottom: 10, background: "rgba(255,255,255,0.04)", borderRadius: 9, border: "1px solid var(--bdr)" }}>
                                                    <span style={{ fontSize: 16 }}>🏨</span>
                                                    <div>
                                                        <div style={{ fontSize: 12, fontWeight: 600 }}>{itinerary.accommodation}</div>
                                                        <div style={{ fontSize: 11, color: "var(--mut)" }}>Starting point for every day</div>
                                                    </div>
                                                </div>
                                            )}

                                            <div className="tl">
                                                {currentDay.map((act, idx) => {
                                                    const prevCoord = idx === 0 ? itinerary.accommodationCoord : currentDay[idx - 1]?.coord;
                                                    const dist = haversine(prevCoord, act.coord);
                                                    const statusClass = act.removed ? "rm" : act.completed ? "cp" : act.locked ? "lk" : "fl";
                                                    return (
                                                        <div key={act.id}>
                                                            {dist != null && (
                                                                <div className="ts" style={{ marginLeft: 4, marginBottom: 4 }}>
                                                                    {transport === "walk" ? "🚶" : transport === "transit" ? "🚌" : "🚕"}
                                                                    <span>{dist < 1 ? `${(dist * 1000).toFixed(0)}m` : `${dist.toFixed(2)}km`}
                                                                        {" · "}{transport === "walk" ? `~${Math.round(dist * 12)} min walk` : transport === "transit" ? `~${Math.round(dist * 4)} min transit` : `~${Math.round(dist * 3)} min`}
                                                                    </span>
                                                                </div>
                                                            )}
                                                            <div className="act" style={{ animationDelay: `${idx * 0.04}s` }}>
                                                                <div className="dot-c"><div className={`dot ${statusClass}`} /></div>
                                                                <div className={`card ${statusClass}`}>
                                                                    <div className="ctop">
                                                                        {editingTime === act.id ? (
                                                                            <input
                                                                                type="time"
                                                                                className="inp ni"
                                                                                style={{ width: 100, padding: '2px 5px', minHeight: 'auto', fontSize: 12 }}
                                                                                autoFocus
                                                                                defaultValue={displayTimeTo24h(act.time)}
                                                                                onBlur={(e) => updateTime(activeDay, act.id, e.target.value)}
                                                                                onKeyDown={(e) => e.key === "Enter" && updateTime(activeDay, act.id, e.target.value)}
                                                                            />
                                                                        ) : (
                                                                            <span className="ctime" onClick={() => setEditingTime(act.id)} style={{ cursor: 'pointer' }}>{act.time}</span>
                                                                        )}
                                                                        <span className="cname">{typeIcon(act.type)} {act.name}</span>
                                                                        <div className="cbts">
                                                                            <button className="ib" onClick={() => toggleLock(activeDay, act.id)} title="Lock/Unlock">{act.locked ? "🔒" : "🔓"}</button>
                                                                            <button className="ib" onClick={() => toggleComplete(activeDay, act.id)} title="Complete/Undo">{act.completed ? "✅" : "✅"}</button>
                                                                            <button className="ib" onClick={() => setDeleteTarget({ di: activeDay, id: act.id, name: act.name })} title="Remove" disabled={act.locked} style={{ opacity: act.locked ? 0.3 : 1, cursor: act.locked ? "not-allowed" : "pointer" }}>❌</button>
                                                                        </div>
                                                                    </div>
                                                                    <div className="cmeta">
                                                                        <span>⏱️ {act.duration}</span>
                                                                        {editingCost === act.id ? (
                                                                            <input
                                                                                type="number"
                                                                                step="1"
                                                                                className="inp ni"
                                                                                placeholder="0.00"
                                                                                style={{ width: 80, padding: '2px 5px', minHeight: 'auto', fontSize: 11 }}
                                                                                autoFocus
                                                                                defaultValue={act.cost === "Free" ? "" : act.cost.replace('€', '')}
                                                                                onBlur={(e) => updateCost(activeDay, act.id, e.target.value)}
                                                                                onKeyDown={(e) => e.key === "Enter" && updateCost(activeDay, act.id, e.target.value)}
                                                                            />
                                                                        ) : (
                                                                            <span onClick={() => setEditingCost(act.id)} style={{ cursor: 'pointer' }}>💶 {act.cost}</span>
                                                                        )}
                                                                        <span>{act.indoor ? "🏠" : "🌿"}</span>
                                                                        {!act.coord && <span style={{ color: "#e8673c" }}>⚠️ not geocoded</span>}
                                                                    </div>
                                                                    {act.desc && <div className="cdesc">{act.desc}</div>}
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            <button className="add-manual-btn" onClick={() => setShowManualAdd(true)}>+</button>
                                        </div>
                                    </>
                                ) : null}
                            </div>
                        </div>
                    )}
                </div>

                {activeTab === "plan" && (
                    <button className="fab" onClick={() => setSidebarOpen(v => !v)}>{sidebarOpen ? "✕" : "⚙️"}</button>
                )}

                {/* Delete Confirmation Modal */}
                {deleteTarget && (
                    <div className="mover" onClick={() => setDeleteTarget(null)}>
                        <div className="modal" style={{ textAlign: "center", width: 340 }} onClick={e => e.stopPropagation()}>
                            <div style={{ fontSize: 42, marginBottom: 12 }}>🗑️</div>
                            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 20, marginBottom: 8, color: "#fb7185" }}>Remove Stop?</div>
                            <div style={{ fontSize: 13, color: "var(--txt2)", marginBottom: 24, lineHeight: 1.6 }}>
                                Are you sure you want to remove "<b>{deleteTarget.name}</b>"? This stop will be permanently deleted from your itinerary.
                            </div>
                            <div style={{ display: "flex", gap: 8 }}>
                                <button className="btn-g" style={{ flex: 1, padding: "10px" }} onClick={() => setDeleteTarget(null)}>Keep it</button>
                                <button className="btn-p" style={{ flex: 1, background: "#fb7185", color: "white", padding: "10px" }} onClick={() => { removeAct(deleteTarget.di, deleteTarget.id); setDeleteTarget(null); }}>Remove</button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Manual Add modal */}
                {showManualAdd && (
                    <div className="mover" onClick={() => { setShowManualAdd(false); setManualForm({ name: "", duration: "1h", cost: "", indoor: true, type: "museum", time: "12:00", desc: "" }); }}>
                        <div className="modal" onClick={e => e.stopPropagation()}>
                            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, marginBottom: 5 }}>Add Activity</div>
                            <div style={{ fontSize: 13, color: "var(--txt2)", marginBottom: 15 }}>Enter details for your new stop.</div>

                            <div className="modal-grid">
                                <div className="modal-full">
                                    <div className="modal-lbl">📍 Name / Place</div>
                                    <input className="inp ni" style={{ textAlign: 'left' }} placeholder="e.g. Tower Bridge" value={manualForm.name} onChange={e => setManualForm({ ...manualForm, name: e.target.value })} />
                                </div>
                                <div>
                                    <div className="modal-lbl">🕒 Time</div>
                                    <input type="time" className="inp ni" value={manualForm.time} onChange={e => setManualForm({ ...manualForm, time: e.target.value })} />
                                </div>
                                <div>
                                    <div className="modal-lbl">⏱️ Duration</div>
                                    <input className="inp ni" placeholder="e.g. 1.5h" value={manualForm.duration} onChange={e => setManualForm({ ...manualForm, duration: e.target.value })} />
                                </div>
                                <div>
                                    <div className="modal-lbl">💶 Cost</div>
                                    <input type="number" step="1" className="inp ni" placeholder="0.00" value={manualForm.cost} onChange={e => setManualForm({ ...manualForm, cost: e.target.value })} />
                                </div>
                                <div>
                                    <div className="modal-lbl">🏷️ Type</div>
                                    <select className="inp ni" style={{ appearance: 'none' }} value={manualForm.type} onChange={e => setManualForm({ ...manualForm, type: e.target.value })}>
                                        {Object.keys({ museum: "🏛️", park: "🌿", food: "🍽️", "local-food": "🥘", nightlife: "🌙", "hidden-gem": "💎", arts: "🎭" }).map(t => <option key={t} value={t}>{t}</option>)}
                                    </select>
                                </div>
                                <div className="modal-full">
                                    <div className="modal-lbl">🏠 Environment</div>
                                    <div className="row">
                                        <button className={`tbtn ${manualForm.indoor ? "on" : ""}`} onClick={() => setManualForm({ ...manualForm, indoor: true })}>🏠 Indoor</button>
                                        <button className={`tbtn ${!manualForm.indoor ? "on" : ""}`} onClick={() => setManualForm({ ...manualForm, indoor: false })}>🌿 Outdoor</button>
                                    </div>
                                </div>
                                <div className="modal-full">
                                    <div className="modal-lbl">📝 Description</div>
                                    <textarea
                                        className="inp ni"
                                        style={{ textAlign: 'left', minHeight: '80px', paddingTop: '10px', resize: 'none' }}
                                        placeholder="Briefly describe this stop..."
                                        value={manualForm.desc}
                                        onChange={e => setManualForm({ ...manualForm, desc: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", marginTop: 20 }}>
                                <button className="btn-g" onClick={() => { setShowManualAdd(false); setManualForm({ name: "", duration: "1h", cost: "", indoor: true, type: "museum", time: "12:00", desc: "" }); }}>Cancel</button>
                                <button className="btn-p" onClick={handleManualAdd} disabled={!manualForm.name.trim() || aiLoading}>
                                    {aiLoading ? "Adding..." : "Add to Itinerary"}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Share modal */}
                {showShare && (
                    <div className="mover" onClick={() => setShowShare(false)}>
                        <div className="modal" onClick={e => e.stopPropagation()}>
                            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 17, marginBottom: 5 }}>Share Itinerary</div>
                            <div style={{ fontSize: 13, color: "var(--txt2)", marginBottom: 14 }}>Share your {itinerary?.city} trip</div>
                            <div style={{ background: "var(--sur2)", border: "1px solid var(--bdr)", borderRadius: 9, padding: "8px 12px", fontSize: 12, color: "var(--acc)", fontFamily: "monospace", marginBottom: 12, wordBreak: "break-all" }}>
                                https://voyager.ai/trip/{itinerary?.city?.toLowerCase().replace(/\s/g, "-")}-{Date.now().toString(36)}
                            </div>
                            <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                                <button className="btn-g" onClick={() => setShowShare(false)}>Close</button>
                                <button className="btn-p" onClick={() => { navigator.clipboard?.writeText("https://voyager.ai/trip/" + itinerary?.city); setShowShare(false); }}>📋 Copy</button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </>
    );
}
