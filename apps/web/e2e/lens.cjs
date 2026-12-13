const { chromium } = require("playwright-core")
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  assert = require("node:assert/strict")
const { spawn, execFileSync } = require("node:child_process"),
  { once } = require("node:events")
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lens-")),
  proof = fs.mkdtempSync(path.join(os.tmpdir(), "agentdesk-proof-"))
const repo = path.join(tmp, "repo")
const save = (name, data) => fs.writeFileSync(path.join(proof, name + ".json"), JSON.stringify(data, null, 2))
const env = { ...process.env }
for (const k in env) if (k.startsWith("AGENTDESK_")) delete env[k]
Object.assign(env, { AGENTDESK_HOME: path.join(tmp, "state"), AGENTDESK_PORT: "0", AGENTDESK_WEB_DIR: path.resolve("apps/web/dist") })
let daemon, browser, page, context
const report = { passed: false, steps: [], errors: [] }
const step = async (name) => {
  report.steps.push(name)
  await page.screenshot({ path: path.join(proof, name + ".png"), fullPage: true })
  fs.writeFileSync(path.join(proof, name + ".aria.txt"), await page.locator("body").ariaSnapshot())
}
async function run() {
  console.log(proof)
  fs.mkdirSync(repo)
  const git = (...args) => execFileSync("git", args, { cwd: repo })
  git("init", "-qb", "main")
  git("-c", "user.name=Demo", "-c", "user.email=demo@localhost", "commit", "-qm", "Baseline", "--allow-empty")
  daemon = spawn("node", ["apps/daemon/dist/main.js"], { env })
  const log = fs.createWriteStream(path.join(proof, "daemon.log"))
  daemon.stdout.pipe(log)
  daemon.stderr.pipe(log)
  const file = path.join(env.AGENTDESK_HOME, "daemon.json")
  for (let i = 0; i < 120 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 50))
  const { url, token } = JSON.parse(fs.readFileSync(file))
  const api = async (p) => {
    const res = await fetch(url + p, { headers: { authorization: "Bearer " + token } })
    assert(res.ok)
    return res.json()
  }
  const info = await api("/info")
  assert(info.version)
  assert.equal(info.pid, daemon.pid)
  assert.equal(info.dataDir, env.AGENTDESK_HOME)
  assert.equal((await fetch(url + "/projects")).status, 401)
  assert.deepEqual(await api("/projects"), [])
  assert((await fetch(url)).ok)
  save("doctor", { info, revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() })
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined })
  context = await browser.newContext({ viewport: { width: 1330, height: 860 } })
  page = await context.newPage()
  page.on("pageerror", (e) => report.errors.push(e.message))
  page.setDefaultTimeout(5500)
  await page.goto(url + "/?token=" + token)
  await page.getByLabel("Project name").waitFor()
  await context.tracing.start({ screenshots: true, snapshots: true })
  await step("register")
  await page.getByLabel("Project name").fill("Payment retries")
  await page.getByLabel("Repository path").fill(repo)
  await page
    .getByLabel("Initial context")
    .fill("Prevent duplicate charges on retry. Review PAY-42 and https://github.com/acme/payments/issues/42.")
  await page.locator("select").selectOption("mock")
  await page.getByRole("button", { name: "Register project" }).click()
  const button = (name) => page.getByRole("button", { name })
  const task = button(/Review Payment retries requirements/)
  await task.waitFor()
  const selected = page.locator("button[aria-pressed=true]")
  await selected.press("ArrowRight")
  assert.equal(await task.getAttribute("aria-pressed"), "true")
  assert(await task.evaluate((el) => document.activeElement === el))
  const project = (await api("/projects"))[0],
    root = "/projects/" + project.id
  assert.equal(project.defaultHarness, "mock")
  await page.getByText("2 nodes · 1 finding").waitFor()
  await step("map")
  await button("Mark done").click()
  await button("Reopen task").waitFor()
  execFileSync(path.resolve("apps/cli/dist/agentdesk"), ["hook", "codex", "session_start"], {
    env,
    cwd: repo,
    input: JSON.stringify({ session_id: "terminal-one", cwd: repo })
  })
  await button("Attach").click()
  await button("Detach").waitFor()
  await step("attached")
  await page.getByLabel("Add context").fill("Respect idempotency keys.")
  await page.getByLabel("Add context").press("Control+Enter")
  await page.getByText("Respect idempotency keys.", { exact: false }).first().waitFor()
  await page.getByText("2 nodes · 2 findings").waitFor()
  execFileSync(path.resolve("apps/cli/dist/agentdesk"), ["intake"], { env, cwd: repo, input: "Log every retry attempt." })
  await page.getByText("2 nodes · 3 findings").waitFor()
  await button("Reopen task").waitFor()
  await page.getByRole("link", { name: "Timeline" }).click()
  await button("Session").click()
  await page.getByText("codex session started").waitFor()
  await step("timeline")
  await page.getByRole("link", { name: "Research" }).click()
  await page.getByLabel("Search research").fill("idempotency")
  await page.locator("article").filter({ hasText: "idempotency" }).waitFor()
  await page.locator("pre").filter({ hasText: "idempotency" }).waitFor()
  await step("research")
  await page.reload()
  await page.getByText("Research vault").waitFor()
  assert((await api(root + "/sessions"))[0].nodeId)
  assert.equal((await api(root + "/intakes")).filter((i) => i.status === "assembled").length, 3)
  assert.equal((await api(root + "/graph")).unblockedTaskIds.length, 0)
  assert(fs.readFileSync(path.join(repo, ".agentdesk/context.md"), "utf8").includes("idempotency"))
  save("graph", await api(root + "/graph"))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("link", { name: "Mind map" }).click()
  await page.getByText("Feature mind map").waitFor()
  await step("mobile")
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  assert.deepEqual(report.errors, [])
  report.passed = true
}
run()
  .catch(async (e) => {
    console.error(e)
    if (page) {
      console.log((await page.locator("body").innerText()).slice(0, 600))
      await step("failure")
    }
    process.exitCode = 1
  })
  .finally(async () => {
    await context?.tracing.stop({ path: path.join(proof, "trace.zip") }).catch(() => {})
    await browser?.close()
    if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
      daemon.kill("SIGTERM")
      await once(daemon, "exit")
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    report.cleaned = true
    save("report", report)
    console.log(report)
  })
