const https = require("https");
const http = require("http");

exports.handler = async function (event) {
  const shipment = event.queryStringParameters?.shipment;
  if (!shipment) {
    return { statusCode: 400, body: JSON.stringify({ error: "Falta shipment" }) };
  }

  let steps = [], fechaEstimada = null, paqueteria = null;

  try {
    const url = `https://tracking.goboxful.com?shipment=${shipment}`;
    const html = await fetchUrl(url);
    
    // Extraer los pasos directamente del HTML con patrones mejorados
    steps = extractStepsFromHTML(html);
    fechaEstimada = extractFechaEstimada(html);
    paqueteria = extractPaqueteria(html);

    // Si no se encontraron pasos, intentar con la API
    if (steps.length === 0 || steps.every(s => s.date === "Pendiente")) {
      const apiResult = await tryBoxFullAPI(shipment);
      if (apiResult && apiResult.steps && apiResult.steps.length > 0) {
        steps = apiResult.steps;
        if (apiResult.fechaEstimada) fechaEstimada = apiResult.fechaEstimada;
        if (apiResult.paqueteria) paqueteria = apiResult.paqueteria;
      }
    }
  } catch(e) {
    console.error("Error fetching Box Full:", e);
    try {
      const apiResult = await tryBoxFullAPI(shipment);
      if (apiResult && apiResult.steps && apiResult.steps.length > 0) {
        steps = apiResult.steps;
        if (apiResult.fechaEstimada) fechaEstimada = apiResult.fechaEstimada;
        if (apiResult.paqueteria) paqueteria = apiResult.paqueteria;
      }
    } catch(e2) {}
  }

  // Asegurar los 5 pasos estándar
  steps = ensureFiveSteps(steps);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    body: JSON.stringify({ steps, fechaEstimada, paqueteria }),
  };
};

// Función principal para extraer pasos del HTML
function extractStepsFromHTML(html) {
  const ALL_STATES = [
    { key: "creado", title: "Creado" },
    { key: "registrado", title: "Registrado" },
    { key: "recolectado", title: "Recolectado" },
    { key: "ruta", title: "Ruta a destino" },
    { key: "entregado", title: "Entregado" }
  ];
  
  let steps = [];
  
  // Buscar el bloque de timeline
  const timelineRegex = /<div[^>]*class="[^"]*timeline[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/i;
  const timelineMatch = html.match(timelineRegex);
  const timelineHtml = timelineMatch ? timelineMatch[1] : html;
  
  for (const state of ALL_STATES) {
    let done = false;
    let date = "Pendiente";
    
    // Patrón para encontrar el estado y su fecha
    // Ejemplo: "Creado" seguido de fecha como "26 mar 2026 · 5:14 pm"
    const statePattern = new RegExp(`${state.title}[\\s\\S]{0,50}?(\\d{1,2}\\s+\\w+\\s+\\d{4}\\s*[·-]?\\s*\\d{1,2}:\\d{2}\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)?)`, "i");
    const stateMatch = timelineHtml.match(statePattern);
    
    if (stateMatch) {
      done = true;
      date = stateMatch[1].trim();
      // Limpiar la fecha
      date = date.replace(/[·-]/g, '·').trim();
    } else {
      // Buscar si el estado aparece como "Completado" (significa que ya pasó pero sin fecha específica)
      const completedPattern = new RegExp(`${state.title}[\\s\\S]{0,30}Completado`, "i");
      if (completedPattern.test(timelineHtml)) {
        done = true;
        date = "Completado";
      }
    }
    
    steps.push({ title: state.title, date: date, done: done });
  }
  
  return steps;
}

function extractFechaEstimada(html) {
  const patterns = [
    /[Ff]echa estimada de entrega[\s\S]{0,100}?(\d{1,2}\s+de\s+\w+\s+\d{4})/i,
    /[Ff]echa estimada[\s\S]{0,100}?(\d{1,2}\s+de\s+\w+\s+\d{4})/i,
    /"estimatedDelivery"\s*:\s*"([^"]+)"/i,
    /entrega estimada[^>]*>([^<]+)</i,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return m[1].trim();
  }
  return null;
}

function extractPaqueteria(html) {
  const patterns = [
    />([A-Z][a-zA-Z\s]{2,20})<\/[^>]*>\s*<[^>]*>[^<]*[Ee]nvío a cargo/i,
    /"carrier"\s*:\s*"([^"]+)"/i,
    /paqueter[^<]{0,30}<\/[^>]*>\s*(?:<[^>]*>){0,3}([A-Z][a-zA-Z\s]{2,25})<\//i,
    /<strong>([A-Z][a-z]+)<\/strong>\s*<br>\s*Envío a cargo/i,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m && m[1].trim().length > 1) return m[1].trim();
  }
  return null;
}

async function tryBoxFullAPI(shipment) {
  const endpoints = [
    `https://api.goboxful.com/shipments/${shipment}`,
    `https://api.goboxful.com/tracking/${shipment}`,
    `https://tracking.goboxful.com/api/shipment/${shipment}`,
    `https://tracking.goboxful.com/api/tracking?number=${shipment}`,
  ];
  
  for (const endpoint of endpoints) {
    try {
      const data = await fetchJson(endpoint);
      if (data && (data.events || data.tracking || data.history)) {
        return parseApiResponse(data);
      }
    } catch(e) {}
  }
  return null;
}

async function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    lib.get(url, { 
      headers: { 
        "User-Agent": "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36",
        "Accept": "application/json",
        "X-Requested-With": "XMLHttpRequest"
      } 
    }, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try { resolve(JSON.parse(data)); } 
        catch(e) { resolve(null); }
      });
    }).on("error", () => resolve(null));
  });
}

function parseApiResponse(data) {
  const ALL_STATES = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];
  const steps = ALL_STATES.map(s => ({ title: s, date: "Pendiente", done: false }));
  
  const events = data?.events || data?.tracking || data?.history || data?.shipment?.events || [];
  if (Array.isArray(events) && events.length > 0) {
    events.forEach(e => {
      const desc = (e.description || e.status || e.event || '').toLowerCase();
      const date = e.timestamp || e.date || e.datetime || '';
      steps.forEach(s => {
        const stepKey = s.title.toLowerCase().split(' ')[0];
        if (desc.includes(stepKey)) {
          s.done = true;
          if (date) s.date = formatDate(date);
          else s.date = "Completado";
        }
      });
    });
  }
  
  return { 
    steps, 
    fechaEstimada: data?.estimatedDelivery || null, 
    paqueteria: data?.carrier || null 
  };
}

function formatDate(dateStr) {
  try {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString('es-HN', { day: '2-digit', month: 'short', year: 'numeric' }) + 
             ' · ' + d.toLocaleTimeString('es-HN', { hour: '2-digit', minute: '2-digit' });
    }
  } catch(e) {}
  return dateStr;
}

function fetchUrl(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(url, { 
      headers: { 
        "User-Agent": "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-HN,es;q=0.9",
        "Cache-Control": "no-cache",
        "Referer": "https://www.goboxful.com/"
      },
      timeout: 10000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchUrl(res.headers.location).then(resolve).catch(reject);
        return;
      }
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
  });
}

function ensureFiveSteps(steps) {
  const ALL_STATES = ["Creado", "Registrado", "Recolectado", "Ruta a destino", "Entregado"];
  
  // Crear mapa de pasos existentes
  const stepsMap = new Map();
  steps.forEach(s => {
    const key = s.title.toLowerCase();
    stepsMap.set(key, s);
  });
  
  // Asegurar que todos los estados existen
  const result = ALL_STATES.map(title => {
    const key = title.toLowerCase();
    if (stepsMap.has(key)) {
      return stepsMap.get(key);
    }
    return { title, date: "Pendiente", done: false };
  });
  
  // Ordenar lógicamente: si un paso posterior está hecho, los anteriores también
  let lastDoneIndex = -1;
  result.forEach((s, i) => {
    if (s.done) lastDoneIndex = i;
  });
  result.forEach((s, i) => {
    if (i <= lastDoneIndex && !s.done) {
      s.done = true;
      if (s.date === "Pendiente") s.date = "Completado";
    }
  });
  
  return result;
}