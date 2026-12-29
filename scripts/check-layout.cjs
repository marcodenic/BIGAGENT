// Run after building the renderer with npm run build.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { join } = require("node:path");

app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});

// Runs inside the built renderer, where container units and SVG layout resolve.
async function measure(privacy, expectedHeight) {
  if (privacy) document.querySelector('[aria-label="Toggle privacy"]').click();
  const deadline = performance.now() + 3000;
  // Electron can acknowledge setSize before Chromium has resized its viewport.
  while (innerHeight !== expectedHeight || !document.querySelector(".agent-stage") || Boolean(document.querySelector(".agent-preview")) === privacy) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for height ${expectedHeight} and preview visibility`);
    await new Promise(requestAnimationFrame);
  }
  await document.fonts.ready;
  await Promise.all([...document.querySelectorAll(".agent-preview img")].map(image => image.decode()));
  await Promise.all(document.getAnimations().filter(a => ["row-arrive", "preview-arrive"].includes(a.animationName)).map(a => a.finished));
  await new Promise(requestAnimationFrame);
  return [...document.querySelectorAll(".message-first")].map(row => {
    const box = selector => row.querySelector(selector)?.getBoundingClientRect().toJSON();
    const copy = row.querySelector(".message-copy");
    const font = parseFloat(getComputedStyle(copy).fontSize);
    const focus = box(".message-focus");
    const container = copy.parentElement;
    const previous = container.style.fontSize;
    container.style.fontSize = `${font + 1}px`;
    const largerFits = copy.getBoundingClientRect().height <= focus.height && copy.scrollWidth <= copy.clientWidth;
    container.style.fontSize = previous;
    return {
      row: row.getBoundingClientRect().left, column: box(".agent-sidebar"), stage: box(".agent-stage"),
      status: box(".sidebar-status"), face: box(".agent-stage svg"), preview: box(".agent-preview"),
      focus, copy: box(".message-copy"), font, largerFits,
      clipped: copy.scrollHeight > copy.clientHeight || copy.scrollWidth > copy.clientWidth,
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
    const read = (privacy, expectedHeight = height) => win.webContents.executeJavaScript(`(${measure})(${privacy}, ${expectedHeight})`);
    const withPreview = await read(false);
    if (count === 1) {
      win.setSize(width, 520);
      const [resized] = await read(false, 520);
      assert.ok(resized.font < withPreview[0].font && !resized.clipped, "refit on window resize");
      win.setSize(width, height);
    }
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
    for (const { focus, copy } of [...withPreview, ...withoutPreview]) {
      assert.ok(copy.top >= focus.top && copy.bottom <= focus.bottom, "keep text inside its own row");
    }
    const [update, longUpdate] = withPreview;
    assert.equal(update.clipped, false, "show the entire paragraph");
    assert.equal(update.largerFits, false, "use the largest font that fits the paragraph");
    if (longUpdate) {
      assert.equal(longUpdate.font, 16);
      assert.ok(longUpdate.clipped, "clamp very long messages at a readable size");
    }
    withoutPreview.forEach(({ font, clipped }, index) => {
      assert.equal(clipped, false);
      assert.ok(font > withPreview[index].font, "grow when a shorter message replaces an update");
    });
    console.log(`Passed ${width}x${height}, ${count} row(s)`);
  } finally {
    win.destroy();
  }
}

async function checkWindowPin() {
  const win = new BrowserWindow({
    width: 420, height: 490, frame: false, show: false,
    webPreferences: { offscreen: true, partition: "pin-test", preload: join(__dirname, "layout-preload.cjs") },
  });
  try {
    const load = () => win.loadFile(join(__dirname, "../out/renderer/index.html"), { query: { count: "2" } });
    const checkPin = (pressed, click = false) => win.webContents.executeJavaScript(`(async () => {
      const deadline = performance.now() + 3000;
      const pin = () => document.querySelector('[aria-label="Always on top"]');
      if (${click}) pin().click();
      while (!pin() || pin().disabled || pin().getAttribute("aria-pressed") !== "${pressed}") {
        if (performance.now() > deadline) throw new Error("Window pin did not reach expected state ${pressed}");
        await new Promise(requestAnimationFrame);
      }
      const dock = document.querySelector(".board-controls").getBoundingClientRect();
      return dock.left >= 0 && dock.right <= innerWidth;
    })()`);
    await load();
    assert.ok(await checkPin(false), "controls fit at minimum window width");
    await checkPin(true, true);
    await load();
    await checkPin(true);
    await checkPin(false, true);
    await load();
    await checkPin(false);
    console.log("Passed window pin default, toggle and persistence");
  } finally {
    win.destroy();
  }
}

app.whenReady().then(async () => {
  await check(1600, 1050, 2);
  await check(920, 520, 2);
  await check(720, 950, 1);
  await checkWindowPin();
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
