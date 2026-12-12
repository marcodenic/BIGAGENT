// Run after building the renderer with npm run build.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { join } = require("node:path");

app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

// Runs inside the built renderer, where container units and SVG layout resolve.
async function measure(privacy) {
  if (privacy) document.querySelector('[aria-label="Toggle privacy"]').click();
  const deadline = performance.now() + 3000;
  while (!document.querySelector(".agent-stage") || Boolean(document.querySelector(".agent-preview")) === privacy) {
    if (performance.now() > deadline) throw new Error("Timed out waiting for preview visibility");
    await new Promise(requestAnimationFrame);
  }
  await document.fonts.ready;
  await Promise.all([...document.querySelectorAll(".agent-preview img")].map(image => image.decode()));
  await Promise.all(document.getAnimations().filter(a => ["row-arrive", "preview-arrive"].includes(a.animationName)).map(a => a.finished));
  return [...document.querySelectorAll(".message-first")].map(row => {
    const box = selector => row.querySelector(selector)?.getBoundingClientRect().toJSON();
    return {
      row: row.getBoundingClientRect().left, column: box(".agent-sidebar"), stage: box(".agent-stage"),
      status: box(".sidebar-status"), face: box(".agent-stage svg"), preview: box(".agent-preview"),
    };
  });
}

async function check(width, height, count) {
  const win = new BrowserWindow({
    width, height, frame: false, show: false,
    webPreferences: { offscreen: true, partition: "layout-test", preload: join(__dirname, "layout-preload.cjs") },
  });
  try {
    await win.loadFile(join(__dirname, "../out/renderer/index.html"), { query: { count: String(count) } });
    const read = privacy => win.webContents.executeJavaScript(`(${measure})(${privacy})`);
    const withPreview = await read(false);
    const withoutPreview = await read(true);
    assert.equal(withPreview.length, count);
    assert.equal(withoutPreview.length, count);
    const center = rect => rect.x + rect.width / 2;
    withPreview.forEach(({ row, column, stage, status, face, preview }, index) => {
      assert.equal(row, 0, "row clipping must allow motion into the gutter");
      assert.ok(column.left > row && face.left > row && face.width > 0);
      assert.ok(Math.abs(center(face) - center(column)) < 1);
      assert.ok(Math.abs(center(face) - center(status)) < 1);
      assert.ok(Math.abs(face.y + face.height / 2 - stage.y - stage.height / 2) < 1);
      assert.ok(preview.width > 0 && preview.top >= stage.top && preview.bottom <= status.top);
      assert.deepEqual(face, withoutPreview[index].face);
      assert.deepEqual(status, withoutPreview[index].status);
    });
    console.log(`Passed ${width}x${height}, ${count} row(s)`);
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  await check(1600, 1050, 2);
  await check(920, 520, 2);
  await check(720, 950, 1);
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
