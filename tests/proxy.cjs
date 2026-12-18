const fs = require("fs"),
  net = require("net"),
  tls = require("tls");
tls
  .createServer(
    {
      key: fs.readFileSync(process.env.TLS_DIR + "/key.pem"),
      cert: fs.readFileSync(process.env.TLS_DIR + "/cert.pem"),
    },
    (client) => {
      const port = {
        "cmb.test": 13000,
        "api.cmb.test": 18080,
        "rtc.cmb.test": 17880,
      }[client.servername];
      if (!port) return client.destroy();
      const peer = net.connect(port, "127.0.0.1");
      peer.on("error", () => client.destroy());
      client.on("error", () => peer.destroy());
      client.pipe(peer).pipe(client);
    },
  )
  .listen(14443, "127.0.0.1");
