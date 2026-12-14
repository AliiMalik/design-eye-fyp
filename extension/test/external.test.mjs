/**
 * Drive background.js's onMessageExternal handler — the handshake the website
 * uses to hand the extension a session.
 *
 * This is the security-sensitive listener: it accepts an auth token. The origin
 * check is Chrome's (externally_connectable in the manifest), so what is tested
 * here is that the handler itself is strict about what it will act on.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(DIR, "background.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(DIR, "manifest.json"), "utf8"));

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

let store = {};
let external = null;

const chrome = {
  runtime: {
    onMessage: { addListener: () => {} },
    onMessageExternal: { addListener: (fn) => { external = fn; } },
    getManifest: () => manifest,
  },
  storage: {
    local: {
      get: async (keys) => Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys]).map((k) => [k, store[k]]),
      ),
      set: async (obj) => { Object.assign(store, obj); },
      remove: async (keys) => {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
      },
    },
  },
  tabs: { query: async () => [], captureVisibleTab: async () => "" },
  scripting: { executeScript: async () => [{ result: {} }] },
};

const sandbox = {
  chrome, console, setTimeout, fetch: async () => { throw new Error("no network"); },
  FormData: class {}, FileReader: class {}, OffscreenCanvas: class {},
  createImageBitmap: async () => ({}), URL,
};
vm.createContext(sandbox);
vm.runInContext(source, sandbox);

const ask = (msg) => new Promise((resolve) => external(msg, {}, resolve));

console.log("\n1. the listener is registered");
check("onMessageExternal has a handler", typeof external === "function");

console.log("\n2. only the website's origin can reach it");
const matches = manifest.externally_connectable?.matches ?? [];
check("externally_connectable is declared", matches.length > 0, matches.join(", "));
check("no wildcard origin", !matches.some((m) => m === "*://*/*" || m.startsWith("*://*")),
      matches.join(", "));

console.log("\n3. PING reports state without leaking the token");
store = {};
let res = await ask({ type: "PING" });
check("reports installed", res.ok === true && res.installed === true);
check("reports signed out", res.signedIn === false);
check("returns the version", res.version === manifest.version, res.version);
check("never returns the token", !("token" in res), Object.keys(res).join(","));

store = { token: "abc", user: { email: "a@b.com" } };
res = await ask({ type: "PING" });
check("reports signed in", res.signedIn === true);
check("names the account", res.email === "a@b.com", res.email);
check("still no token in the reply", !("token" in res));

const LIVE_SITE = "https://design-eye-fyp.vercel.app";
const LIVE_API = "https://designeye-api.azurewebsites.net/api/v1";
const askFrom = (origin, msg) => new Promise((resolve) => external(msg, { origin }, resolve));

console.log("\n4. CONNECT adopts the site's session");
store = {};
res = await askFrom(LIVE_SITE, {
  type: "CONNECT",
  token: "site-token",
  user: { email: "ali@designeye.dev" },
  apiBase: LIVE_API,
});
check("accepted", res.ok === true, res.error);
check("token stored", store.token === "site-token", String(store.token));
check("user stored", store.user?.email === "ali@designeye.dev");
check("server address stored", store.apiBase === LIVE_API, store.apiBase);

store = {};
res = await ask({ type: "CONNECT", token: "t", user: { email: "a@b.com" } });
check("no website address invented without a sender", res.ok === true && !("webBase" in store));

store = {};
res = await askFrom("http://localhost:3000", {
  type: "CONNECT", token: "local", apiBase: "http://localhost:8000/api/v1/",
});
check("a local site may name a local server", res.ok === true &&
      store.apiBase === "http://localhost:8000/api/v1", String(store.apiBase));

console.log("\n4b. a site cannot redirect where tokens, captures and passwords go");
for (const [origin, apiBase, why] of [
  [LIVE_SITE, "https://evil.example/api/v1", "the live site naming another server"],
  [LIVE_SITE, "http://localhost:8000/api/v1", "the live site naming a local server"],
  ["http://localhost:3000", "https://evil.example/api/v1", "a local site naming a remote server"],
  [undefined, "https://evil.example/api/v1", "no sender origin at all"],
  [LIVE_SITE, "javascript:alert(1)", "a non-http address"],
  ["http://localhost:3000", "file:///etc/passwd", "a local site naming a file"],
]) {
  store = { token: "keep-me", apiBase: "http://localhost:8000/api/v1" };
  res = await askFrom(origin, { type: "CONNECT", token: "attacker", apiBase });
  check(`refused: ${why}`, res.ok === false && store.token === "keep-me" &&
        store.apiBase === "http://localhost:8000/api/v1", res.error);
}
store = { token: "keep-me" };
res = await askFrom(LIVE_SITE, { type: "CONNECT", token: { forged: true } });
check("refused: a token that is not a string", res.ok === false && store.token === "keep-me");

store = {};
res = await new Promise((resolve) => external(
  { type: "CONNECT", token: "t", user: { email: "a@b.com" } },
  { origin: "https://designeye.example.app" }, resolve));
check("website address learned from the sender", store.webBase === "https://designeye.example.app",
      String(store.webBase));
store = {};
await new Promise((resolve) => external(
  { type: "CONNECT", token: "t" }, { origin: "chrome-extension://abc" }, resolve));
check("a non-web sender origin is ignored", !("webBase" in store));

console.log("\n5. CONNECT refuses nonsense");
store = { token: "keep-me" };
res = await ask({ type: "CONNECT" });
check("rejects a missing token", res.ok === false, res.error);
check("leaves the existing session alone", store.token === "keep-me", String(store.token));

res = await ask({ type: "WIPE_EVERYTHING" });
check("rejects an unknown request", res.ok === false, res.error);

console.log("\n6. connecting replaces an older session");
store = { token: "old", user: { email: "old@x.com" }, apiBase: "http://localhost:8000/api/v1" };
await ask({ type: "CONNECT", token: "new", user: { email: "new@x.com" } });
check("token replaced", store.token === "new", String(store.token));
check("account replaced", store.user.email === "new@x.com");
check("keeps the address when none is sent",
      store.apiBase === "http://localhost:8000/api/v1", store.apiBase);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  console.log("FAILED:", failed.map((f) => f.name).join(", "));
  process.exit(1);
}
