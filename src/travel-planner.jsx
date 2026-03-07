import { useState, useEffect, useRef } from "react";
import "./App.css";
import "./index.css";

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
        await new Promise(r => setTimeout(r, 50));
        const res = await fetch(
            `https://photon.komoot.io/api/?q=${encodeURIComponent(address)}&limit=1`
        );
        const data = await res.json();
        if (data.features?.[0]) {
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

        map.on('popupopen', (e) => {
            const popup = e.popup;
            setTimeout(() => {
                const container = popup.getElement();
                if (container) {
                    const height = container.offsetHeight;
                    const point = map.project(popup.getLatLng());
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

        markersRef.current.forEach(m => map.removeLayer(m));
        polylinesRef.current.forEach(p => map.removeLayer(p));
        markersRef.current = [];
        polylinesRef.current = [];

        const daysToRender = showAllDays ? itinerary.days.map((_, i) => i) : [activeDay];
        const allCoords = [];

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
              </div>
            </div>
          `)
                    .addTo(map);
                marker._voyagerId = act.id;
                markersRef.current.push(marker);
            });

            if (acts.length > 1) {
                const coords = acts.map(a => a.coord);
                const pl = L.polyline(coords, {
                    color: col,
                    weight: showAllDays && di !== activeDay ? 2 : 4,
                    opacity: showAllDays && di !== activeDay ? 0.45 : 0.85,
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
        if (marker) marker.openPopup();
    };

    async function recalculateRoute() {
        if (!itinerary || !window.L) return;
        setRouteLoading(true);
        const L = window.L;
        const map = mapInstanceRef.current;
        polylinesRef.current.forEach(p => map.removeLayer(p));
        polylinesRef.current = [];
        const daysToRender = showAllDays ? itinerary.days.map((_, i) => i) : [activeDay];
        for (const di of daysToRender) {
            const col = DAY_COLORS[di % DAY_COLORS.length];
            const acts = (itinerary.days[di] || []).filter(a => !a.removed && a.coord);
            if (acts.length < 2) continue;
            const coords = itinerary.accommodationCoord ? [itinerary.accommodationCoord, ...acts.map(a => a.coord)] : acts.map(a => a.coord);
            const routeCoords = await fetchOSRMRoute(coords, "foot");
            if (routeCoords) {
                const pl = L.polyline(routeCoords, { color: col, weight: 4, opacity: 0.85 }).addTo(map);
                polylinesRef.current.push(pl);
            }
        }
        setRouteLoading(false);
    }

    const currentActs = itinerary ? (showAllDays ? itinerary.days.flatMap(d => d.filter(a => !a.removed)) : (itinerary.days[activeDay] || []).filter(a => !a.removed)) : [];
    const dayDistance = itinerary ? itinerary.days.map((acts) => {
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
            <div style={{ flex: 1, position: "relative", display: "flex", flexDirection: "column" }}>
                {itinerary ? (
                    <>
                        <div ref={mapRef} style={{ flex: 1, background: "#0a0f1e" }} />
                        <div style={{ position: "absolute", top: 14, left: "50%", transform: "translateX(-50%)", zIndex: 1000, display: "flex", gap: 6, background: "rgba(10,15,30,0.9)", borderRadius: 14, padding: "7px 12px" }}>
                            {itinerary.days.map((_, i) => (
                                <button key={i} onClick={() => { onDayChange(i); setShowAllDays(false); }} style={{ padding: "5px 13px", borderRadius: 8, background: activeDay === i && !showAllDays ? DAY_COLORS[i % DAY_COLORS.length] : "rgba(255,255,255,0.1)", color: "#fff", border: "none" }}>Day {i + 1}</button>
                            ))}
                            <button onClick={() => setShowAllDays(v => !v)} style={{ padding: "5px 13px", borderRadius: 8, background: showAllDays ? "rgba(255,255,255,0.3)" : "transparent", color: "#fff", border: "1px solid #fff" }}>All</button>
                        </div>
                        <div style={{ position: "absolute", bottom: 18, left: 18, zIndex: 1000, display: "flex", gap: 8 }}>
                            <button onClick={recalculateRoute} disabled={routeLoading} style={{ background: "#000", color: "#fff", padding: "7px 14px", borderRadius: 10 }}>{routeLoading ? "..." : "🔄 Route"}</button>
                        </div>
                    </>
                ) : <div style={{ flex: 1, background: "#0a0f1e", display: "flex", alignItems: "center", justifyContent: "center" }}>🗺️ Start in the Plan tab</div>}
            </div>
            <div style={{ width: 280, background: "#111827", padding: 15, overflowY: "auto" }}>
                {itinerary && currentActs.map((act) => (
                    <div key={act.id} onClick={() => focusActivity(act.id)} style={{ padding: 10, borderBottom: "1px solid #333", cursor: "pointer" }}>
                        <div style={{ fontWeight: 700 }}>{act.name}</div>
                        <div style={{ fontSize: 11 }}>{act.time} · {act.cost}</div>
                    </div>
                ))}
            </div>
        </div>
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  MAIN APP
// ═════════════════════════════════════════════════════════════════════════════
async function callGeminiProxy(prompt) {
    const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt }),
    });
    if (!res.ok) throw new Error("API Proxy error");
    const data = await res.json();
    return data.text;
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

    const toggleInterest = i => setInterests(p => p.includes(i) ? p.filter(x => x !== i) : [...p, i]);

    async function geocodeItinerary(raw, accomm) {
        setGeocoding(true);
        const accommCoord = await geocodeAddress(`${accomm || raw.city}, ${raw.city}`);
        const geocodedDays = [];
        for (const day of raw.days) {
            const acts = [];
            for (const act of day) {
                const coord = await geocodeAddress(`${act.name}, ${raw.city}`);
                acts.push({ ...act, coord });
            }
            geocodedDays.push(optimiseRoute(acts, accommCoord));
        }
        setGeocoding(false);
        return { ...raw, accommodation: accomm, accommodationCoord: accommCoord, days: geocodedDays };
    }

    const generateItinerary = async () => {
        if (!destination.trim()) return;
        setLoading(true); setItinerary(null);
        const numDays = (startDate && endDate) ? Math.max(1, Math.min(7, Math.round((new Date(endDate) - new Date(startDate)) / 86400000))) : 1;
        try {
            const prompt = `Create a ${numDays}-day travel itinerary for ${destination}. 
Interests: ${interests.join(", ")}, Transport: ${transport}, Budget: ${budget}.
Return ONLY valid JSON: {"city":"${destination}","days":[[{"id":1,"time":"9:00 AM","name":"...","type":"museum","duration":"2h","cost":"€10","indoor":true,"desc":"..."},...], ...]}`;
            const text = await callGeminiProxy(prompt);
            const raw = JSON.parse(text.replace(/```json|```/g, "").trim());
            const final = await geocodeItinerary(raw, accommodation);
            setItinerary(final);
        } catch (err) { console.error(err); }
        setLoading(false);
    };

    const regenerate = async () => {
        if (!itinerary) return; setLoading(true);
        try {
            const prompt = `Regenerate Day ${activeDay + 1} itinerary for ${itinerary.city}. Return ONLY a JSON array: [{id,time,name,type,duration,cost,indoor,desc}]`;
            const text = await callGeminiProxy(prompt);
            const parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
            const geocoded = [];
            for (const act of parsed) {
                const coord = await geocodeAddress(`${act.name}, ${itinerary.city}`);
                geocoded.push({ ...act, coord });
            }
            const updatedDays = [...itinerary.days];
            updatedDays[activeDay] = optimiseRoute(geocoded, itinerary.accommodationCoord);
            setItinerary({ ...itinerary, days: updatedDays });
        } catch (err) { console.error(err); }
        setLoading(false);
    };

    return (
        <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "#0a0f1e", color: "#fff", fontFamily: "sans-serif" }}>
            <div style={{ padding: 20, borderBottom: "1px solid #333", display: "flex", gap: 20 }}>
                <button onClick={() => setActiveTab("plan")} style={{ background: activeTab === "plan" ? "#f5a623" : "transparent", color: "#fff", border: "1px solid #f5a623", padding: "5px 15px", borderRadius: 5 }}>Plan</button>
                <button onClick={() => setActiveTab("explore")} style={{ background: activeTab === "explore" ? "#f5a623" : "transparent", color: "#fff", border: "1px solid #f5a623", padding: "5px 15px", borderRadius: 5 }}>Explore</button>
            </div>

            {activeTab === "plan" ? (
                <div style={{ flex: 1, display: "flex" }}>
                    <div style={{ width: 300, padding: 20, borderRight: "1px solid #333" }}>
                        <input placeholder="Destination" value={destination} onChange={e => setDestination(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 10, background: "#111827", color: "#fff", border: "1px solid #333" }} />
                        <input placeholder="Starting from" value={accommodation} onChange={e => setAccommodation(e.target.value)} style={{ width: "100%", padding: 10, marginBottom: 10, background: "#111827", color: "#fff", border: "1px solid #333" }} />
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 15 }}>
                            {INTERESTS.map(i => <button key={i} onClick={() => toggleInterest(i)} style={{ padding: "3px 10px", borderRadius: 20, background: interests.includes(i) ? "#f5a623" : "#333", border: "none", color: "#fff", fontSize: 12 }}>{i}</button>)}
                        </div>
                        <button onClick={generateItinerary} disabled={loading || geocoding} style={{ width: "100%", padding: 12, background: "#f5a623", color: "#000", fontWeight: 700, border: "none", borderRadius: 5 }}>{loading || geocoding ? "..." : "Generate"}</button>
                    </div>
                    <div style={{ flex: 1, padding: 20, overflowY: "auto" }}>
                        {itinerary ? (
                            <>
                                <h2>{itinerary.city}</h2>
                                <div style={{ display: "flex", gap: 10, margin: "20px 0" }}>
                                    {itinerary.days.map((_, i) => <button key={i} onClick={() => setActiveDay(i)} style={{ padding: 10, background: activeDay === i ? "#f5a623" : "#333", border: "none", color: "#fff" }}>Day {i + 1}</button>)}
                                    <button onClick={regenerate} style={{ marginLeft: "auto" }}>Regen Day</button>
                                </div>
                                {itinerary.days[activeDay].map(act => (
                                    <div key={act.id} style={{ padding: 15, background: "#111827", marginBottom: 10, borderRadius: 10 }}>
                                        <div style={{ fontWeight: 700, color: "#f5a623" }}>{act.time} - {act.name}</div>
                                        <div style={{ fontSize: 13, marginTop: 5 }}>{act.desc}</div>
                                    </div>
                                ))}
                            </>
                        ) : <div style={{ opacity: 0.5, textAlign: "center", marginTop: 100 }}>Plan a trip to see details</div>}
                    </div>
                </div>
            ) : <ExploreMap itinerary={itinerary} activeDay={activeDay} onDayChange={setActiveDay} />}
        </div>
    );
}
