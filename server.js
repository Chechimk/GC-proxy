const express = require("express");
const httpProxy = require("http-proxy");

const app = express();

// Optimize for high concurrency
app.set('trust proxy', true);

const proxy = httpProxy.createProxyServer({ 
  changeOrigin: true,
  secure: false,  // Accept self-signed certificates
  proxyTimeout: 3600000,  // 1 hour timeout (in milliseconds)
  timeout: 3600000,  // 1 hour timeout
  agent: false,  // Disable connection pooling for WebSocket
  ws: true
});

// VPS targets with WebSocket support - Read from environment variables
// Configure these in Cloud Run console under "Variables & Secrets"
// Example:
//   PROXY_TARGET_1 = ws://your-ip:80
//   PATH_1 = app11
//   PROXY_TARGET_2 = ws://another-ip:80
//   PATH_2 = app12
const proxies = {};

// Load all PROXY_TARGET_* and PATH_* environment variables
let index = 1;
while (true) {
  const target = process.env[`PROXY_TARGET_${index}`];
  const path = process.env[`PATH_${index}`];
  
  if (target && path) {
    proxies[path] = target;
    console.log(`Loaded: /${path} -> ${target}`);
    index++;
  } else {
    break;
  }
}

// Log warning if no proxies configured
if (Object.keys(proxies).length === 0) {
  console.warn("WARNING: No proxy targets configured! Add PROXY_TARGET_* and PATH_* environment variables in Cloud Console.");
}

// Dynamically create routes for all configured proxies
Object.keys(proxies).forEach(path => {
  const target = proxies[path];
  
  app.all(`/${path}`, (req, res) => {
    console.log(`Incoming request to /${path} -> ${target}`);
    req.url = req.url.replace(new RegExp(`^/${path}`), '/ssh-ws');
    proxy.web(req, res, { target: target, ws: true }, (err) => {
      console.error("Proxy error:", err);
      res.status(500).send("Proxy error: " + err.message);
    });
  });
});

// Reject all other routes
app.use((req, res) => {
  const availablePaths = Object.keys(proxies).map(p => '/' + p).join(', ');
  res.status(404).send(`Invalid path. Available paths: ${availablePaths || 'None configured'}`);
});

proxy.on("error", (err, req, res) => {
  console.error("Proxy error:", err);
  if (res && !res.headersSent) {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end("Proxy failed: " + err.message);
  }
});

// Keep connections alive
proxy.on("proxyReq", (proxyReq, req, res) => {
  proxyReq.setHeader("Connection", "keep-alive");
});

// Prevent connection timeout
setInterval(() => {
  // Keep event loop active
}, 50000); // Every 50 seconds

const PORT = process.env.PORT || 8080;
const server = app.listen(PORT, () => {
  console.log(`Proxy running on port ${PORT}`);
  console.log(`Configured paths: ${Object.keys(proxies).map(p => '/' + p).join(', ')}`);
});

// Handle WebSocket upgrade requests
server.on("upgrade", (req, socket, head) => {
  console.log("WebSocket upgrade request to:", req.url);
  console.log("Original headers:", req.headers);
  
  let target = null;
  let matchedPath = null;
  
  // Check if URL matches any configured path
  for (const path of Object.keys(proxies)) {
    if (req.url.startsWith(`/${path}`)) {
      matchedPath = path;
      target = proxies[path];
      req.url = req.url.replace(new RegExp(`^/${path}`), '/ssh-ws');
      console.log(`Proxying to ${target}:`, req.url);
      break;
    }
  }
  
  if (target) {
    // Add required WebSocket headers if missing
    if (!req.headers['sec-websocket-version']) {
      req.headers['sec-websocket-version'] = '13';
    }
    if (!req.headers['sec-websocket-key']) {
      req.headers['sec-websocket-key'] = Buffer.from(Date.now().toString()).toString('base64');
    }
    
    proxy.ws(req, socket, head, { 
      target: target,
      secure: false,  // Accept self-signed certs
      changeOrigin: true,
      ws: true
    }, (err) => {
      console.error("WebSocket proxy error:", err);
      socket.destroy();
    });
  } else {
    console.log(`Rejected request - path not configured. Available paths: ${Object.keys(proxies).join(', ')}`);
    socket.destroy();
  }
});
