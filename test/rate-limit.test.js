const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { loginLimiter } = require("../middleware/rateLimit");

test("el límite de login cuenta por visitante y no por el proxy", async (t) => {
  const app = express();
  app.set("trust proxy", 1);
  app.post("/login", loginLimiter, (_req, res) => res.sendStatus(401));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));

  // Mismo proxy intermedio para todos, como en Railway
  const login = async (ip, proxy = "152.233.0.1") =>
    (
      await fetch(`http://127.0.0.1:${server.address().port}/login`, {
        method: "POST",
        headers: { "X-Real-IP": ip, "X-Forwarded-For": `${ip}, ${proxy}` },
      })
    ).status;

  for (let i = 0; i < 10; i++) assert.equal(await login("203.0.113.1"), 401);
  assert.equal(await login("203.0.113.1"), 429);
  assert.equal(await login("203.0.113.1", "152.233.0.2"), 429);
  assert.equal(await login("203.0.113.2"), 401);

  // Una cabecera inválida cae en req.ip
  assert.equal(await login("no-es-ip"), 401);
});
