const { createMultiUserApp } = require('./src/multiuser');
const port = process.env.PORT || 8000,
    host = process.env.HOST || '127.0.0.1'; // HOST=0.0.0.0 to reach it from other devices (put HTTPS in front)
const server = createMultiUserApp({ dataDir: process.env.DATA_DIR || 'data' }).listen(
    port,
    host,
    () => console.log(`Planner on http://${host}:${port}`),
);

// `docker stop` sends SIGTERM: finish open requests, then exit (a process running as PID 1 would otherwise ignore it).
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
        console.log(`${signal}: shutting down`);
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 5000).unref();
    });
}
