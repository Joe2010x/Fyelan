const test = require("node:test");
const assert = require("node:assert/strict");

const containment = require("../game/containment.js");

const contained = {
  uid: 65532,
  rootReadOnly: true,
  dockerSocket: false,
  port: 8080,
  env: { PORT: "8080", NODE_ENV: "production", PATH: "/usr/bin" },
};

test("a properly contained runtime passes", () => {
  assert.deepEqual(containment.inspect(contained), { ok: true, problems: [] });
});

test("running as root fails", () => {
  const result = containment.inspect({ ...contained, uid: 0 });
  assert.equal(result.ok, false);
  assert.deepEqual(result.problems, ["running as root"]);
});

test("a writable root filesystem fails", () => {
  const result = containment.inspect({ ...contained, rootReadOnly: false });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /root filesystem is writable/);
});

test("a root filesystem that cannot be verified fails closed", () => {
  const result = containment.inspect({ ...contained, rootReadOnly: null });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /could not verify the root filesystem/);
});

test("a visible docker socket fails", () => {
  const result = containment.inspect({ ...contained, dockerSocket: true });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /docker socket/);
});

test("a missing PORT fails, because nothing could reach the runtime", () => {
  const result = containment.inspect({ ...contained, port: 0 });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(), /PORT/);
});

test("credential-looking variables are refused, whatever they are called", () => {
  for (const name of [
    "BETTER_AUTH_SECRET",
    "VULTR_INFERENCE_API_KEY",
    "EVROC_API_TOKEN",
    "SOME_PASSWORD",
    "GH_CREDENTIAL",
  ]) {
    const result = containment.inspect({ ...contained, env: { ...contained.env, [name]: "x" } });
    assert.equal(result.ok, false, `${name} should be refused`);
    assert.match(result.problems.join(), new RegExp(name));
  }
});

test("harmless variables are not mistaken for secrets", () => {
  const result = containment.inspect({
    ...contained,
    env: { PORT: "8080", HOST: "0.0.0.0", NODE_ENV: "production", PATH: "/usr/bin", HOME: "/home/node" },
  });
  assert.deepEqual(result.problems, []);
});

test("every problem is reported, not just the first one", () => {
  const result = containment.inspect({
    uid: 0,
    rootReadOnly: false,
    dockerSocket: true,
    port: 0,
    env: { BETTER_AUTH_SECRET: "x" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 5);
});

test("probe() returns the shape inspect() expects", () => {
  const probed = containment.probe();
  assert.equal(typeof probed.uid, "number");
  assert.ok(probed.rootReadOnly === true || probed.rootReadOnly === false || probed.rootReadOnly === null);
  assert.equal(typeof probed.dockerSocket, "boolean");
  assert.equal(typeof probed.port, "number");
  assert.equal(typeof probed.env, "object");
});
