const { createInterviewServer } = require('../lib/interview/server.cjs');

const port = Number(process.env.INTERVIEW_PORT || 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('INTERVIEW_PORT 必须是有效端口');
}

const app = createInterviewServer();
app.server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? '端口已在使用，请换一个 INTERVIEW_PORT' : error.message);
  process.exitCode = 1;
  void app.close();
});
app.server.listen(port, '127.0.0.1', () => {
  console.log('面试驱动进步  http://127.0.0.1:' + port);
});
