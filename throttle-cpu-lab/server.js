
const http = require("http");
const { performance } = require("perf_hooks");

const server = http.createServer((req, res) => {

  if (req.url === "/work") {

    const start = performance.now();

    // CPU-intensive work.
    // Fixed amount of work per request.
    let result = 0;

    for (let i = 0; i < 30000000; i++) {
      result += Math.sqrt(i);
    }

    const duration = performance.now() - start;

    console.log(
      `Request completed in ${duration.toFixed(2)} ms`
    );

    res.writeHead(200, {
      "Content-Type": "application/json"
    });

    res.end(JSON.stringify({
      message: "Request completed",
      processingTimeMs: duration.toFixed(2),
      result: result
    }));

  } else {
    res.writeHead(200);
    res.end("CPU demo application is running");
  }

});

server.listen(8080, () => {
  console.log("Application listening on port 8080");
});
