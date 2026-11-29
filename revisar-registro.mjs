/**
 * Recorre el registro y el login de cada web con un navegador real. No crea cuentas ni manda correos.
 * Por sitio: el botón de la portada lleva al registro, la opción con correo muestra su campo y la de Google llega a
 * Google. Si algo falla, vuelve a intentar ese sitio una vez antes de darlo por caído.
 * Local: node revisar-registro.mjs (CHROME_PATH apunta a un Chromium; SOLO=<id> revisa una sola web).
 */
import { mkdirSync, readFileSync } from "node:fs";

// La llave de un solo uso se lee del evento, nunca del entorno: el registro de un repositorio público imprime el entorno.
const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
const NONCE = event.inputs?.nonce || "";
if (NONCE) console.log(`::add-mask::${NONCE}`);
const RESULT_URL = process.env.RESULT_URL || "";

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  ({ chromium } = await import("playwright-core"));
}

const SHOTS = new URL("./capturas/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const GOOGLE = /accounts\.google\.com/;
const WAIT = 20_000;

/** Sin parámetros ni fragmento en las direcciones: pueden traer datos de sesión y este registro es público. */
const clean = (text) => text.replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1");

/** Hace clic en el primer enlace o botón visible con ese texto. */
async function clickText(page, text) {
  const target = page.getByRole("link", { name: text }).or(page.getByRole("button", { name: text })).filter({ visible: true }).first();
  await target.click({ timeout: WAIT });
}

/** Espera a que la página (o una ventana nueva que abra el clic) llegue a Google. */
async function expectGoogle(context, page, click) {
  const popup = context.waitForEvent("page", { timeout: WAIT }).catch(() => null);
  await click();
  const reached = await Promise.race([
    page.waitForURL(GOOGLE, { timeout: WAIT }).then(() => page.url()),
    popup.then(async (p) => {
      if (!p) return new Promise(() => {});
      await p.waitForURL(GOOGLE, { timeout: WAIT });
      return p.url();
    }),
  ]).catch(() => null);
  if (!reached) throw new Error(`El botón de Google no llevó a Google (quedó en ${page.url()})`);
}

const visible = (page, selector) => page.locator(selector).filter({ visible: true }).first().waitFor({ timeout: WAIT });

/** Espera a que React tome el control del elemento: antes de eso el botón se ve, pero no hace nada. */
const reactReady = (page, selector) =>
  page.waitForFunction(
    (sel) => {
      const el = document.querySelector(sel);
      return !!el && Object.keys(el).some((k) => k.startsWith("__react"));
    },
    selector,
    { timeout: 30_000 },
  );

/** Cómo se entra en cada web. `open` deja la página en el registro; `email` y `google` parten de ahí. */
const SITES = [
  {
    id: "contestohoy",
    name: "ContestoHoy",
    home: "https://contestohoy.com",
    open: async (page) => {
      await clickText(page, /iniciar sesión/i);
      await page.getByRole("button", { name: /continuar con google/i }).waitFor({ timeout: WAIT });
    },
    email: async (page) => {
      await clickText(page, /correo y contraseña/i);
      await visible(page, "input[type=email]");
      await visible(page, "input[type=password]");
    },
    google: async (page, context) => {
      await page.locator("#login-terms").check({ timeout: WAIT });
      await expectGoogle(context, page, () => clickText(page, /continuar con google/i));
    },
  },
  {
    id: "cartolapro",
    name: "CartolaPro",
    home: "https://cartolapro.com",
    open: async (page) => {
      await clickText(page, /crear cuenta gratis/i);
      await visible(page, "input[type=email]");
    },
    email: async (page) => {
      await visible(page, "input[type=email]");
      await visible(page, "input[type=password]");
    },
    google: async (page, context) => expectGoogle(context, page, () => clickText(page, /crear cuenta con google/i)),
  },
  {
    id: "goodberry",
    name: "GoodBerry",
    home: "https://goodberry.app",
    open: async (page) => {
      await clickText(page, /^ingresar$/i);
      await visible(page, "input[type=email]");
    },
    email: async (page) => {
      await visible(page, "input[type=email]");
      await visible(page, "input[type=password]");
    },
    google: async (page, context) => expectGoogle(context, page, () => clickText(page, /continuar con google/i)),
  },
  {
    id: "kallu",
    name: "Kallu",
    home: "https://trykallu.com",
    // Se toca hasta 3 veces, como lo haría una persona.
    open: async (page) => {
      await reactReady(page, "button[data-track=signup_hero]");
      for (let i = 0; ; i++) {
        await clickText(page, /^(crear cuenta|create account)$/i);
        await page.waitForTimeout(1_000);
        if (await page.locator("input[type=email]").filter({ visible: true }).count()) return;
        if (i === 2) throw new Error("Timeout: el registro no quedó abierto");
      }
    },
    email: async (page) => {
      await visible(page, "input[type=email]");
      await visible(page, "input[type=password]");
    },
    google: async (page, context) => expectGoogle(context, page, () => clickText(page, /(crear|create).*google/i)),
  },
  {
    id: "perfucheck",
    name: "Perfucheck",
    home: "https://www.perfucheck.com",
    open: async (page) => {
      await page.locator('a[href="/mi-cuenta"]').filter({ visible: true }).filter({ hasText: /crear/i }).first().click({ timeout: WAIT });
      await page.getByRole("button", { name: /entrar con mi correo/i }).waitFor({ timeout: WAIT });
    },
    email: async (page) => {
      await clickText(page, /entrar con mi correo/i);
      await visible(page, "main input[type=email], input[type=email]:not([name=buscar-barra])");
    },
    // Botón oficial de Google: un iframe de accounts.google.com que abre una ventana.
    google: async (page, context) => {
      const frame = page.locator('iframe[src*="accounts.google.com/gsi/button"]').filter({ visible: true }).first();
      await frame.waitFor({ timeout: WAIT }).catch(() => {
        throw new Error("No aparece el botón de Google");
      });
      await expectGoogle(context, page, () => frame.contentFrame().locator("div[role=button], button").first().click({ timeout: WAIT }));
    },
  },
];

const STEPS = [
  ["open", "El botón de la portada lleva al registro"],
  ["email", "Entrar con correo"],
  ["google", "Entrar con Google"],
];
/** Qué se ve cuando un paso se queda esperando (los errores de Playwright no le dicen nada a quien los lee). */
const TIMEOUT_DETAIL = {
  open: "Al tocar el botón de la portada no apareció el registro en 20 segundos.",
  email: "No apareció el campo para entrar con correo.",
  google: "No apareció o no respondió el botón de Google.",
};

async function runSite(browser, site) {
  const steps = [];
  const host = new URL(site.home).hostname.replace(/^www\./, "");
  for (const [key, label] of STEPS) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: "es-CL", extraHTTPHeaders: { "accept-language": "es-CL,es;q=0.9" } });
    const page = await context.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(`error de la página: ${e.message.split("\n")[0].slice(0, 160)}`));
    page.on("requestfailed", (r) => problems.push(`no cargó ${r.url()} (${r.failure()?.errorText})`));
    page.on("response", (r) => {
      if (r.status() >= 400 && new URL(r.url()).hostname.endsWith(host)) problems.push(`HTTP ${r.status()} ${r.url()}`);
    });
    try {
      await page.goto(site.home, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await site.open(page);
      if (key !== "open") await site[key](page, context);
      steps.push({ name: label, ok: true });
    } catch (e) {
      const raw = clean((e instanceof Error ? e.message : String(e)).split("\n")[0]);
      const detail = /timeout/i.test(raw) ? TIMEOUT_DETAIL[key] : raw.slice(0, 300);
      steps.push({ name: label, ok: false, detail });
      for (const p of problems.slice(0, 8)) console.log(`      [${site.id}/${key}] ${clean(p).slice(0, 200)}`);
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: `${SHOTS}${site.id}-${key}.png` }).catch(() => {});
      // Sin llegar al registro, los otros dos pasos no se pueden probar.
      if (key === "open") {
        for (const [, other] of STEPS.slice(1)) steps.push({ name: other, ok: false, detail: "No se pudo llegar al registro desde la portada." });
        break;
      }
    } finally {
      await context.close();
    }
  }
  return steps;
}

// Chromium completo (channel "chromium"), no el reducido que Playwright usa por defecto sin ventana: con ese, el botón
// oficial de Google no abre su ventana.
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chromium" });
const results = [];
for (const site of SITES.filter((s) => !process.env.SOLO || s.id === process.env.SOLO)) {
  let steps = await runSite(browser, site);
  if (steps.some((s) => !s.ok)) {
    // Un tropiezo de red no es una caída: se vuelve a intentar una vez, 30 segundos después.
    await new Promise((r) => setTimeout(r, 30_000));
    steps = await runSite(browser, site);
  }
  const ok = steps.every((s) => s.ok);
  results.push({ product: site.id, ok, steps });
  console.log(`${ok ? "OK   " : "FALLA"} ${site.name}`);
  for (const s of steps) if (!s.ok) console.log(`      ${s.name}: ${s.detail}`);
}
await browser.close();

// Sin llave (corrida a mano) no se entrega nada: el resultado queda solo en este registro.
if (NONCE && RESULT_URL) {
  const res = await fetch(RESULT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nonce: NONCE, runUrl: process.env.RUN_URL || null, results }),
  });
  console.log(`Resultado entregado: HTTP ${res.status}`);
  if (!res.ok) process.exitCode = 1;
}
if (results.some((r) => !r.ok)) process.exitCode = 1;
