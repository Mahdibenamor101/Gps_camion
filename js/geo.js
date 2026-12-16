/* Geometry helpers: polyline decoding, distances, snapping to a route. */
const Geo = (() => {
  const R = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;
  const deg = (r) => (r * 180) / Math.PI;

  /** Decode a Valhalla polyline (precision 6) into [[lat, lon], ...]. */
  function decodePolyline(str, precision = 6) {
    const factor = Math.pow(10, precision);
    const out = [];
    let index = 0, lat = 0, lon = 0;
    while (index < str.length) {
      for (const which of [0, 1]) {
        let result = 0, shift = 0, b;
        do {
          b = str.charCodeAt(index++) - 63;
          result |= (b & 0x1f) << shift;
          shift += 5;
        } while (b >= 0x20);
        const delta = result & 1 ? ~(result >> 1) : result >> 1;
        if (which === 0) lat += delta; else lon += delta;
      }
      out.push([lat / factor, lon / factor]);
    }
    return out;
  }

  function distance(a, b) {
    const dLat = rad(b[0] - a[0]);
    const dLon = rad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function bearing(a, b) {
    const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
    const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) -
      Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
    return (deg(Math.atan2(y, x)) + 360) % 360;
  }

  /** Point at fraction t between a and b (fine for short segments). */
  function lerp(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Project p onto segment a-b using a local equirectangular plane. Returns {t, dist}. */
  function projectOnSegment(p, a, b) {
    const k = Math.cos(rad(p[0]));
    const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const q = lerp(a, b, t);
    return { t, dist: distance(p, q), point: q };
  }

  /** Cumulative distances (m) along a coordinate array. */
  function cumulative(coords) {
    const cum = new Float64Array(coords.length);
    for (let i = 1; i < coords.length; i++) cum[i] = cum[i - 1] + distance(coords[i - 1], coords[i]);
    return cum;
  }

  /**
   * Snap p to a route. Searches segments from `hint` forward (and a little back) first,
   * falling back to the whole route. Returns {seg, t, dist, along, point}.
   */
  function snap(p, coords, cum, hint = 0) {
    let best = null;
    const scan = (from, to) => {
      for (let i = Math.max(0, from); i < Math.min(coords.length - 1, to); i++) {
        const pr = projectOnSegment(p, coords[i], coords[i + 1]);
        if (!best || pr.dist < best.dist) best = { seg: i, t: pr.t, dist: pr.dist, point: pr.point };
      }
    };
    scan(hint - 5, hint + 400);
    if (!best || best.dist > 50) scan(0, coords.length);
    if (!best) return null;
    const segLen = cum[best.seg + 1] - cum[best.seg];
    best.along = cum[best.seg] + segLen * best.t;
    return best;
  }

  /** Point and bearing at a given distance along the route. */
  function pointAlong(coords, cum, d) {
    if (d <= 0) return { point: coords[0], bearing: bearing(coords[0], coords[1] || coords[0]), seg: 0 };
    let lo = 0, hi = cum.length - 1;
    if (d >= cum[hi]) return { point: coords[hi], bearing: bearing(coords[hi - 1], coords[hi]), seg: hi - 1 };
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid; else hi = mid;
    }
    const segLen = cum[hi] - cum[lo] || 1;
    return { point: lerp(coords[lo], coords[hi], (d - cum[lo]) / segLen), bearing: bearing(coords[lo], coords[hi]), seg: lo };
  }

  function formatDistance(m) {
    if (m >= 10000) return `${Math.round(m / 1000)} km`;
    if (m >= 1000) return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
    if (m >= 100) return `${Math.round(m / 50) * 50} m`;
    return `${Math.max(0, Math.round(m / 10) * 10)} m`;
  }

  function formatDuration(s) {
    const mins = Math.round(s / 60);
    if (mins < 60) return `${mins} min`;
    const h = Math.floor(mins / 60);
    return `${h} h ${String(mins % 60).padStart(2, '0')}`;
  }

  function formatClock(date) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }

  return { decodePolyline, distance, bearing, snap, cumulative, pointAlong, formatDistance, formatDuration, formatClock };
})();
