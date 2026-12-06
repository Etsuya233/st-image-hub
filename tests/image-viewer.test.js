import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createImageTransform } from '../src/image-viewer.js';

function createView(imageWidth = 1600, imageHeight = 1200, width = 800, height = 600) {
  const view = createImageTransform();
  view.setImage(imageWidth, imageHeight);
  view.resize(width, height);
  return view;
}

test('wheel zoom keeps the point under the cursor anchored', () => {
  const view = createView();
  const cursor = { x: 230, y: -140 };
  const before = view.read();
  view.zoomBy(2, cursor);
  const after = view.read();
  assert.equal(after.zoom, 2);
  assert.equal(after.x + cursor.x * after.scale / before.scale, cursor.x);
  assert.equal(after.y + cursor.y * after.scale / before.scale, cursor.y);
});

test('pinch zoom tracks both scale and movement of the midpoint', () => {
  const view = createView();
  view.zoomBy(2, { x: 50, y: -50 }, { x: 90, y: 10 });
  assert.deepEqual(view.read(), { x: -10, y: 110, zoom: 2, maxZoom: 8, scale: 1, angle: 0 });
});

test('panning is bounded and the fitted axis stays centered', () => {
  const view = createView(1600, 400, 800, 600);
  view.zoomBy(2);
  view.pan(999, -999);
  assert.equal(view.read().x, 400);
  assert.equal(view.read().y, 0);
  view.pan(-9999, 0);
  assert.equal(view.read().x, -400);
  view.zoomBy(0.01);
  assert.equal(view.read().zoom, 1);
  assert.equal(view.read().x, 0);
});

test('quarter-turns after fitting swap image bounds and fit the whole image', () => {
  const view = createView(1600, 600, 400, 600);
  assert.equal(view.read().scale, 0.25);
  view.rotate(1);
  assert.equal(view.read().angle, 90);
  assert.equal(view.read().scale, 0.375);
  view.rotate(-1);
  assert.equal(view.read().angle, 0);
  view.rotate(-1);
  assert.equal(view.read().angle, 270);
});

test('rotating a zoomed image retains the detail at the center when it fits', () => {
  const view = createView();
  view.zoomBy(3);
  view.pan(120, 80);
  const scale = view.read().scale;
  view.rotate(1);
  assert.equal(view.read().angle, 90);
  assert.equal(view.read().scale, scale);
  assert.equal(view.read().x, -80);
  assert.equal(view.read().y, 120);
  view.fit();
  assert.equal(view.read().angle, 90);
  assert.equal(view.read().zoom, 1);
  view.fit(true);
  assert.equal(view.read().angle, 0);
});

test('resize refits the image and large originals can still reach native size', () => {
  const view = createView(5000, 3000, 320, 600);
  view.zoomBy(1000);
  assert.equal(view.read().scale, 1);
  view.fit();
  view.resize(600, 320);
  assert.equal(view.read().scale, 320 / 3000);
  assert.equal(view.read().x, 0);
  assert.equal(view.read().y, 0);
});
