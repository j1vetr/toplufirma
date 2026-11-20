// Seed with cari-odeme-fixture.ts --no-receipt and clean up with the same script.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBrowser, el } from "./browser-cdp.mjs";

const fixture = JSON.parse(await readFile("/tmp/cari-odeme-browser-fixture.json", "utf8"));
assert.equal(fixture.receiptId, null, "Use the isolated fixture without receipts");
const browser = await createBrowser();
const { command, evaluate, until, click, type, screenshot } = browser;
const button = (text, root = "document") =>
  `Array.from(${root}.querySelectorAll("button")).find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
const dialog = el('[role="dialog"][data-state="open"]');
const navigate = (path) => command("Page.navigate", { url: `http://localhost:80${path}` });
const api = (path) => evaluate(
  `fetch(${JSON.stringify(path)}, {headers:{Authorization:"Bearer "+localStorage.getItem("panel_token")}}).then(r=>{if(!r.ok) throw new Error("API "+r.status); return r.json()})`,
);
try {
  await navigate("/");
  await until(`!!${el('input[type="password"]')}`, "login");
  await type('input[type="email"]', fixture.email);
  await type('input[type="password"]', fixture.parola);
  await click(button("GİRİŞ YAP"));
  await until(`!!localStorage.getItem("panel_token")`, "normal login");
  await evaluate(`localStorage.setItem("aktifSirketId",${JSON.stringify(String(fixture.catiId))})`);
  for (const [id, tutar] of fixture.faturaIds.map((id, index) => [id, index === 0 ? 250 : 500])) {
    await navigate(`/faturalar/${id}`);
    await until(`!!${button("Tahsilattan Ödendi")}`, "invoice payment action");
    await click(button("Tahsilattan Ödendi"));
    await until(`!!${dialog}`, "payment dialog");
    assert.ok(!await evaluate(`${dialog}.textContent.includes("Kullanılabilir tahsilat")`));
    await type('[role="dialog"][data-state="open"] input[type="number"]', tutar);
    const save = button("Kaydet", `(${dialog})`);
    await until(`!!(${save}) && !(${save}).disabled`, "save enabled with zero available receipts");
    if (tutar === 250) await screenshot("/tmp/manuel-fatura-odeme.png");
    await click(save);
    await until(`!${dialog}`, "save succeeded");
    await until(`!!${button("Manuel ödemeyi kaldır")}`, "manual payment history");
    const invoice = await api(`/api/faturalar/${id}`);
    assert.equal(invoice.durum, tutar === 500 ? "odendi" : "kismi_odendi");
    assert.equal(invoice.odenenTutar, tutar);
    assert.equal(invoice.kalanTutar, 500 - tutar);
  }
  const receipts = await api(`/api/odemeler?catiFirmaId=${fixture.catiId}`);
  assert.equal(receipts.length, 0, "manual payments never create new receipts");
  assert.deepEqual(browser.errors, []);
  console.log("PASS: 250 USD partial and 500 USD full manual payments with zero receipts.");
} finally {
  await browser.close();
}
