import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { encodeBinaryStl } from '../src/lib/dev';
import { COPY, describeTooManyFiles } from '../src/page/page-state';
import {
  generateRecessBase,
  generateWingedFigure,
  movedSoup,
  WINGED_FIGURE,
} from '../src/regression/shapes';

/**
 * A figure in several files (#93, design notes docs/design/marks-where-parts-meet.md §6.2 and
 * docs/design/patches-where-parts-meet.md §7, §11 step 9): the parts question, a part lying apart
 * joined by two pairs, the base and figure after it; parts without a base, pulled apart; too many
 * files. Generated files, picked through #file.
 */

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.waitForTimeout(300);
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

const file = (name: string, soup: Float32Array) => ({
  name,
  mimeType: 'model/stl',
  buffer: Buffer.from(encodeBinaryStl(soup)),
});

type Asked = NonNullable<Window['__mt']['state']['question']>;
type MeetAsked = Extract<Asked, { kind: 'meet' }>;

async function question(page: Page, after = 0): Promise<Asked> {
  await page.waitForFunction(
    (s) => (window.__mt.state.question?.serial ?? 0) > s && window.__mt.state.page === 'asking',
    after,
  );
  return page.evaluate(() => window.__mt.state.question!);
}
const current = (page: Page): Promise<MeetAsked> =>
  page.evaluate(() => window.__mt.state.question!) as Promise<MeetAsked>;

async function ended(page: Page): Promise<void> {
  await page.waitForFunction(
    () => (window.__mt.state.stats || window.__mt.state.error) && !window.__mt.state.busy,
  );
}

async function open(page: Page): Promise<void> {
  await page.goto('/?bake=off');
  await page.waitForFunction(() => window.__mt?.state.ready === true);
}

const WING_MOVE: [number, number, number] = [50, 0, 0];
const moved = (p: readonly number[]): [number, number, number] => [
  p[0]! + WING_MOVE[0],
  p[1]! + WING_MOVE[1],
  p[2]! + WING_MOVE[2],
];

test('joins a wing that lies apart by two pairs, then asks about the base and the figure', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing } = generateWingedFigure();
  await page.setInputFiles('#file', [
    file('body.stl', body),
    file('wing.stl', movedSoup(wing, WING_MOVE)),
    file('recess-base.stl', generateRecessBase()),
  ]);
  const parts = (await question(page)) as MeetAsked;
  expect(parts).toMatchObject({ kind: 'meet', about: 'parts', stage: 'pairs', proposed: true });
  expect(parts.shown.map((s) => s.file)).toEqual([0, 1]);
  // The wing lies 50 mm apart: nothing touches, nothing is proposed.
  expect(parts.pairs).toEqual([]);
  await expect(page.locator('#meet-question')).toHaveText(COPY.askPairs);
  await expect(page.locator('#meet-hint')).toHaveText(
    'Nothing touches. Tap where they touch, or confirm to keep the parts where their files put them.',
  );
  await expect(page.locator('#meet-parts li')).toHaveText([
    'body · the body',
    'wing · lies apart: mark where it goes',
  ]);
  await expect(page.locator('#meet-confirm')).toHaveText(COPY.confirmPairs);
  await shoot(page, testInfo, 'parts-wing-apart');

  // The body's shoulder plate and the wing's root; then a second pair on the same faces, the
  // wing tapped first.
  await page.evaluate((point) => window.__mt.tap(0, point), WINGED_FIGURE.joint);
  await page.evaluate((point) => window.__mt.tap(1, point), moved(WINGED_FIGURE.joint));
  await page.evaluate(() => window.__mt.addPair());
  const second: [number, number, number] = [8.5, 1, 13];
  await page.evaluate((point) => window.__mt.tap(1, point), moved(second));
  await page.evaluate((point) => window.__mt.tap(0, point), second);
  const marked = await current(page);
  expect(marked.pairs.map(({ on, of }) => [on?.file, of?.file])).toEqual([
    [0, 1],
    [0, 1],
  ]);
  await expect(page.locator('#meet-hint')).toHaveText(
    'Tap a part in place and the part that goes there, where they touch.',
  );
  await shoot(page, testInfo, 'parts-wing-pairs');

  await page.evaluate(() => window.__mt.fitMeeting());
  const joined = await current(page);
  expect(joined.stage).toBe('fitted');
  expect(joined.parts[1]).toMatchObject({ file: 1, source: 'marked' });
  await expect(page.locator('#meet-question')).toHaveText(COPY.askParts);
  await expect(page.locator('#meet-parts li')).toHaveText([
    'body · the body',
    'wing · set where you marked · kept upright',
  ]);
  await expect(page.locator('#meet-adjust')).toBeVisible();
  await expect(page.locator('#meet-confirm')).toHaveText(COPY.confirmParts);
  await shoot(page, testInfo, 'parts-wing-joined');

  await page.evaluate(() => window.__mt.confirmMeet());
  const base = await question(page, joined.serial);
  expect(base).toMatchObject({ kind: 'up', role: 'base', file: 2 });
  await expect(page.locator('#ask-base-choice')).toBeVisible();
  await page.evaluate(() => window.__mt.confirmUp());
  const figure = await question(page, base.serial);
  expect(figure).toMatchObject({ kind: 'up', role: 'figure', file: 0 });
  expect(figure.shown.map((s) => s.file)).toEqual([0, 1]);
  await expect(page.locator('#ask-file')).toHaveText('Figure: body.stl + wing.stl');
  await page.evaluate(() => window.__mt.confirmUp());
  const meeting = await question(page, figure.serial);
  expect(meeting).toMatchObject({ kind: 'meet', about: 'base', stage: 'pairs' });
  await page.evaluate(() => window.__mt.confirmMeet());
  await page.evaluate(() => window.__mt.confirmMeet());
  await ended(page);

  await expect(page.locator('#heading')).toHaveText('body + wing + recess-base');
  const stats = await page.evaluate(() => window.__mt.state.stats!);
  expect(stats.asked.map((a) => a.role)).toEqual(['parts', 'base', 'figure', 'meet']);
  expect(stats.pair!.parts.map((p) => p.source)).toEqual(['body', 'marked']);
  expect(stats.choices.parts!.joints[0]!.pairs).toHaveLength(2);
  await page.locator('#pair').evaluate((details: HTMLDetailsElement) => (details.open = true));
  await expect(page.locator('#pair-parts')).toHaveText('Parts: wing marked');
  await expect(page.locator('#pair-files')).toHaveText(
    'Base: recess-base.stl · Figure: body.stl + wing.stl',
  );
  await expect(page.locator('#mark-parts')).toBeVisible();
});

test('makes parts of one figure when there is no base, pulls them apart, refuses a seventh file', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing } = generateWingedFigure();
  await page.setInputFiles('#file', [file('body.stl', body), file('wing.stl', wing)]);
  const base = await question(page);
  expect(base).toMatchObject({ kind: 'up', role: 'base' });
  await page.evaluate(() => window.__mt.chooseBase(null));
  const parts = (await question(page, base.serial)) as MeetAsked;
  expect(parts).toMatchObject({
    kind: 'meet',
    about: 'parts',
    proposed: true,
    roles: { baseFile: null, figureFiles: [0, 1] },
  });
  // The wing is where its file puts it: the pair where it touches the body is proposed.
  expect(parts.pairs).toHaveLength(1);
  expect(parts.apart!.shown.map((s) => s.file)).toEqual([0, 1]);
  // The parts start laid apart; Show in place puts them where their files put them.
  await expect(page.locator('#meet-apart')).toHaveText(COPY.showInPlace);
  await shoot(page, testInfo, 'parts-pulled-apart');
  await page.locator('#meet-apart').click();
  await expect(page.locator('#meet-apart')).toHaveText(COPY.pullApart);
  await shoot(page, testInfo, 'parts-in-place');
  // A kit in place has no final view: one Confirm.
  await page.evaluate(() => window.__mt.confirmMeet());
  const mini = await question(page, parts.serial);
  expect(mini).toMatchObject({ kind: 'up', role: 'mini' });
  await page.evaluate(() => window.__mt.confirmUp());
  await ended(page);
  const stats = await page.evaluate(() => window.__mt.state.stats!);
  expect(stats.pair).toMatchObject({ placement: null, baseOrientation: null });
  expect(stats.asked.map((a) => a.role)).toEqual(['parts', 'mini']);
  await page.locator('#pair').evaluate((details: HTMLDetailsElement) => (details.open = true));
  await expect(page.locator('#pair-files')).toHaveText('Figure: body.stl + wing.stl');
  await expect(page.locator('#add-base')).toBeVisible();

  const seven = Array.from({ length: 7 }, (_, k) => file(`part-${k}.stl`, wing));
  await page.setInputFiles('#file', seven);
  await page.waitForFunction(() => window.__mt.state.page === 'error');
  await expect(page.locator('#status')).toHaveText(describeTooManyFiles(6));
  expect(await page.evaluate(() => window.__mt.state.errorCode)).toBe('too-many-files');
});

/** A soup moved onto its own print plate: centred on the origin across x and y, on z = 0. */
function plateShift(soup: Float32Array): [number, number, number] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, soup[i + k]!);
      max[k] = Math.max(max[k]!, soup[i + k]!);
    }
  return [-(min[0]! + max[0]!) / 2, -(min[1]! + max[1]!) / 2, -min[2]!];
}
const onItsPlate = (soup: Float32Array): Float32Array => movedSoup(soup, plateShift(soup));
const shifted = (p: readonly number[], by: readonly number[]): [number, number, number] => [
  p[0]! + by[0]!,
  p[1]! + by[1]!,
  p[2]! + by[2]!,
];

test('assembles a print-plate kit one part at a time, allows picking next and stepping back', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing, tip } = generateWingedFigure();
  await page.setInputFiles('#file', [
    file('body.stl', onItsPlate(body)),
    file('wing.stl', onItsPlate(wing)),
    file('tip.stl', onItsPlate(tip)),
    file('recess-base.stl', generateRecessBase()),
  ]);
  const step1 = (await question(page)) as MeetAsked;
  expect(step1).toMatchObject({
    about: 'parts',
    stage: 'pairs',
    proposed: true,
    inPlace: false,
    assembly: {
      assembled: [0],
      next: 1,
      remaining: [1, 2],
      step: 1,
      totalSteps: 2,
    },
  });
  expect(step1.pairs).toEqual([]);
  // Only the anchor (body) and next part (wing) are shown; tip is waiting.
  expect(step1.apart!.shown.map((s) => s.file)).toEqual([0, 1]);
  await expect(page.locator('#meet-step')).toHaveText('Step 1 of 2 · attach wing');
  await expect(page.locator('#meet-start-field')).toBeVisible();
  await expect(page.locator('#meet-next-field')).toBeVisible();
  await expect(page.locator('#meet-prev')).toBeHidden();
  await expect(page.locator('#meet-hint')).toHaveText(
    'Each part comes on its own. Tap where two parts touch, on both, to put them together.',
  );
  await expect(page.locator('#meet-apart')).toBeHidden();
  await expect(page.locator('#meet-parts li')).toHaveText([
    'body · the body',
    'wing · lies apart: mark where it goes',
    'tip · waiting',
  ]);
  await expect(page.locator('#meet-pairs .chip')).toHaveCount(0);
  await expect(page.locator('#meet-confirm')).toBeDisabled();
  await shoot(page, testInfo, 'step1-pairs');

  // Switch which remaining part comes next: tip instead of wing.
  await page.evaluate(() => window.__mt.selectNextPart(2));
  const switched = await current(page);
  expect(switched.assembly).toMatchObject({ step: 1, next: 2 });
  expect(switched.apart!.shown.map((s) => s.file)).toEqual([0, 2]);
  await expect(page.locator('#meet-step')).toHaveText('Step 1 of 2 · attach tip');
  // Switch back to wing and mark body + wing.
  await page.evaluate(() => window.__mt.selectNextPart(1));
  const [byBody, byWing, byTip] = [body, wing, tip].map(plateShift);
  await page.evaluate((p) => window.__mt.tap(0, p), shifted(WINGED_FIGURE.joint, byBody!));
  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.joint, byWing!));
  await expect(page.locator('#meet-confirm')).toBeEnabled();
  await page.evaluate(() => window.__mt.fitMeeting());
  const fitted1 = await current(page);
  expect(fitted1.stage).toBe('fitted');
  expect(fitted1.shown.map((s) => s.file)).toEqual([0, 1]);
  await expect(page.locator('#meet-step')).toHaveText('Step 1 of 2 · check wing');
  await expect(page.locator('#meet-confirm')).toHaveText(COPY.confirmNextPart);
  await shoot(page, testInfo, 'step1-fitted');

  // Confirm step 1 -> step 2 shows assembled [body, wing] plus tip apart.
  await page.evaluate(() => window.__mt.confirmMeet());
  const step2 = (await question(page, fitted1.serial)) as MeetAsked;
  expect(step2).toMatchObject({
    about: 'parts',
    stage: 'pairs',
    assembly: {
      assembled: [0, 1],
      next: 2,
      remaining: [2],
      step: 2,
      totalSteps: 2,
    },
  });
  expect(step2.apart!.shown.map((s) => s.file)).toEqual([0, 1, 2]);
  await expect(page.locator('#meet-step')).toHaveText('Step 2 of 2 · attach tip');
  await expect(page.locator('#meet-start-field')).toBeHidden();
  await expect(page.locator('#meet-next-field')).toBeHidden();
  await expect(page.locator('#meet-prev')).toBeVisible();
  await expect(page.locator('#meet-confirm')).toBeDisabled();
  await shoot(page, testInfo, 'step2-pairs');

  // Previous part returns to step 1 with its marks preserved; re-fit and advance back to step 2.
  await page.locator('#meet-prev').click();
  const backStep1 = (await question(page, step2.serial)) as MeetAsked;
  expect(backStep1).toMatchObject({
    stage: 'pairs',
    proposed: false,
    assembly: { step: 1, next: 1 },
  });
  expect(backStep1.pairs.map(({ on, of }) => [on?.file, of?.file])).toEqual([[0, 1]]);
  await page.evaluate(() => window.__mt.fitMeeting());
  const refit1 = await current(page);
  await page.evaluate(() => window.__mt.confirmMeet());
  await question(page, refit1.serial);

  // Mark wing + tip on step 2, fit, inspect, and advance to base question.
  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.tipJoint, byWing!));
  await page.evaluate((p) => window.__mt.tap(2, p), shifted(WINGED_FIGURE.tipJoint, byTip!));
  await expect(page.locator('#meet-confirm')).toBeEnabled();
  await page.evaluate(() => window.__mt.fitMeeting());
  const fitted2 = await current(page);
  expect(fitted2.stage).toBe('fitted');
  expect(fitted2.parts.map((p) => p.source)).toEqual(['body', 'marked', 'marked']);
  await expect(page.locator('#meet-step')).toHaveText('Step 2 of 2 · check tip');
  await expect(page.locator('#meet-confirm')).toHaveText(COPY.confirmParts);
  await shoot(page, testInfo, 'step2-fitted');

  await page.evaluate(() => window.__mt.confirmMeet());
  const base = await question(page, fitted2.serial);
  expect(base).toMatchObject({ kind: 'up', role: 'base', file: 3 });
  await page.evaluate(() => window.__mt.cancel());
});

test('picks a different starting part and records anchor in choices', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing, tip } = generateWingedFigure();
  const [byBody, byWing, byTip] = [body, wing, tip].map(plateShift);
  await page.setInputFiles('#file', [
    file('body.stl', onItsPlate(body)),
    file('wing.stl', onItsPlate(wing)),
    file('tip.stl', onItsPlate(tip)),
    file('recess-base.stl', generateRecessBase()),
  ]);
  const step1 = (await question(page)) as MeetAsked;
  await page.selectOption('#meet-start', '1');
  const reAnchored = (await question(page, step1.serial)) as MeetAsked;
  expect(reAnchored.assembly).toMatchObject({
    assembled: [1],
    next: 0,
    remaining: [0, 2],
    step: 1,
    totalSteps: 2,
  });

  // Attach body (0) onto wing (1), then tip (2) onto wing (1).
  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.joint, byWing!));
  await page.evaluate((p) => window.__mt.tap(0, p), shifted(WINGED_FIGURE.joint, byBody!));
  await page.evaluate(() => window.__mt.fitMeeting());
  const fit1 = await current(page);
  await page.evaluate(() => window.__mt.confirmMeet());
  await question(page, fit1.serial);

  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.tipJoint, byWing!));
  await page.evaluate((p) => window.__mt.tap(2, p), shifted(WINGED_FIGURE.tipJoint, byTip!));
  await page.evaluate(() => window.__mt.fitMeeting());
  const fit2 = await current(page);
  await page.evaluate(() => window.__mt.confirmMeet());

  const base = await question(page, fit2.serial);
  expect(base).toMatchObject({ kind: 'up', role: 'base', file: 3 });
  await page.evaluate(() => window.__mt.confirmUp());
  const figure = await question(page, base.serial);
  await page.evaluate(() => window.__mt.confirmUp());
  const meetQ = await question(page, figure.serial);
  expect(meetQ).toMatchObject({ kind: 'meet', about: 'base', stage: 'pairs' });
  await page.evaluate(() => window.__mt.confirmMeet());
  await page.evaluate(() => window.__mt.confirmMeet());
  await ended(page);

  const stats = await page.evaluate(() => window.__mt.state.stats!);
  expect(stats.pair!.parts.map((p) => p.source)).toEqual(['marked', 'body', 'marked']);
  expect(stats.choices.parts!.anchor).toBe(1);
});

test('drops the joints when another base is chosen after them', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing } = generateWingedFigure();
  await page.setInputFiles('#file', [
    file('body.stl', body),
    file('wing.stl', movedSoup(wing, WING_MOVE)),
    file('recess-base.stl', generateRecessBase()),
  ]);
  await question(page);
  await page.evaluate((point) => window.__mt.tap(0, point), WINGED_FIGURE.joint);
  await page.evaluate((point) => window.__mt.tap(1, point), moved(WINGED_FIGURE.joint));
  await page.evaluate(() => window.__mt.fitMeeting());
  const fitted = await current(page);
  await page.evaluate(() => window.__mt.confirmMeet());
  const base = await question(page, fitted.serial);
  expect(base).toMatchObject({ kind: 'up', role: 'base', file: 2 });
  // The wing named as the base: the joint that placed it names a file that is no part now.
  await page.evaluate(() => window.__mt.chooseBase(1));
  const again = await question(page, base.serial);
  expect(again).toMatchObject({ kind: 'meet', about: 'parts', proposed: true, marks: null });
  // The body and the recess base, both generated on the origin, read as laid out for print:
  // confirmed with nothing marked, the final view comes before the next question.
  await page.evaluate(() => window.__mt.confirmMeet());
  const final = await question(page, again.serial);
  expect(final).toMatchObject({ kind: 'meet', about: 'parts', stage: 'fitted' });
  await page.evaluate(() => window.__mt.confirmMeet());
  const next = await question(page, final.serial);
  expect(next).toMatchObject({ kind: 'up', role: 'base', file: 1 });
  expect(await page.evaluate(() => window.__mt.state.error)).toBeNull();
  await page.evaluate(() => window.__mt.cancel());
});

test('tweaks an attached part with fine controls, free move/rotate, and resets at fitted stage (#205)', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing } = generateWingedFigure();
  await page.setInputFiles('#file', [
    file('body.stl', body),
    file('wing.stl', movedSoup(wing, WING_MOVE)),
  ]);
  const baseQ = await question(page);
  await page.evaluate(() => window.__mt.chooseBase(null));
  const parts = (await question(page, baseQ.serial)) as MeetAsked;
  expect(parts.about).toBe('parts');

  await page.evaluate((p) => window.__mt.tap(0, p), WINGED_FIGURE.joint);
  await page.evaluate((p) => window.__mt.tap(1, p), moved(WINGED_FIGURE.joint));
  await page.evaluate(() => window.__mt.fitMeeting());
  const fitted = await current(page);
  expect(fitted.stage).toBe('fitted');
  expect(fitted.fitFrame!.files).toEqual([1]);
  expect(fitted.fitFrame!.tweaked).toBe(false);
  const initialWing = fitted.parts[1]!;

  await page.locator('#meet-move-step [data-move-step="2"]').click();
  await expect(page.locator('#meet-adjust [data-meet-lift="1"]')).toHaveText('Raise 2 mm');
  let serial = fitted.serial;
  await page.locator('#meet-adjust [data-meet-slide="u:1"]').click();
  await question(page, serial);

  await page.locator('#meet-turn-step [data-turn-step="5"]').click();
  serial = (await current(page)).serial;
  await page.locator('#meet-adjust [data-meet-turn="1"]').click();
  await question(page, serial);

  const rot: [number, number, number, number] = [
    0,
    Math.sin((8 * Math.PI) / 360),
    0,
    Math.cos((8 * Math.PI) / 360),
  ];
  await page.evaluate((r) => window.__mt.rotateMeeting(r), rot);
  const tweaked = await current(page);
  expect(tweaked.fitFrame!.tweaked).toBe(true);
  await page.evaluate(() => window.__mt.setCamera(34, 22, 1.2));
  await shoot(page, testInfo, 'parts-fitted-gizmo');

  serial = tweaked.serial;
  await page.locator('#meet-reset-fit').click();
  await question(page, serial);
  const reset = await current(page);
  expect(reset.fitFrame!.tweaked).toBe(false);
  expect(reset.parts[1]!.translation).toEqual(initialWing.translation);
  expect(reset.parts[1]!.rotation).toEqual(initialWing.rotation);

  await page.evaluate(() => window.__mt.moveMeeting([0.5, -0.5, 0.25]));
  await page.evaluate((r) => window.__mt.rotateMeeting(r), rot);
  const beforeConfirm = (await current(page)).serial;
  await page.evaluate(() => window.__mt.confirmMeet());
  const upQ = await question(page, beforeConfirm);
  expect(upQ).toMatchObject({ kind: 'up', role: 'mini' });
  await page.evaluate(() => window.__mt.confirmUp());
  await ended(page);

  const stats = await page.evaluate(() => window.__mt.state.stats!);
  expect(stats.choices.parts!.joints[0]!.moveMm).toBeDefined();
  expect(stats.choices.parts!.joints[0]!.rotate).toBeDefined();
});

test('connects a third part onto two already-assembled parts and keeps assembled-group rotation (#212)', async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  await open(page);
  const { body, wing, tip } = generateWingedFigure();
  const [byBody, byWing, byTip] = [body, wing, tip].map(plateShift);
  await page.setInputFiles('#file', [
    file('body.stl', onItsPlate(body)),
    file('wing.stl', onItsPlate(wing)),
    file('tip.stl', onItsPlate(tip)),
    file('recess-base.stl', generateRecessBase()),
  ]);
  const step1 = (await question(page)) as MeetAsked;
  expect(step1.assembly).toMatchObject({ step: 1, next: 1 });

  await page.evaluate((p) => window.__mt.tap(0, p), shifted(WINGED_FIGURE.joint, byBody!));
  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.joint, byWing!));
  await page.evaluate(() => window.__mt.fitMeeting());
  const fit1 = await current(page);
  await page.evaluate(() => window.__mt.confirmMeet());

  const step2 = (await question(page, fit1.serial)) as MeetAsked;
  expect(step2.assembly).toMatchObject({ assembled: [0, 1], next: 2, step: 2 });
  // Look at buttons combine assembled parts into one "Assembled" button.
  await expect(page.locator('#meet-view button')).toHaveText(['Assembled', 'tip', 'All']);

  // Rotate assembled group +90° about X (Pitch +90°), verify Reset enables, and capture the orient gizmo screenshot.
  await expect(page.locator('#meet-orient-reset')).toBeDisabled();
  await page.locator('#meet-orient [data-orient-axis="pitch"][data-orient-deg="90"]').click();
  const rotatedStep2 = await question(page, step2.serial);
  expect((rotatedStep2 as MeetAsked).assembly!.assembledRotated).toBe(true);
  await expect(page.locator('#meet-orient-reset')).toBeEnabled();
  await page.locator('#meet-orient-by-hand').check();
  await shoot(page, testInfo, 'parts-step2-orient-gizmo');
  await page.locator('#meet-orient-by-hand').uncheck();

  // Attach tip (2) using Pair 1 on body (0) and Pair 2 on wing (1) — both already assembled!
  await page.evaluate((p) => window.__mt.tap(0, p), shifted(WINGED_FIGURE.joint, byBody!));
  await page.evaluate((p) => window.__mt.tap(2, p), shifted(WINGED_FIGURE.tipJoint, byTip!));
  await page.evaluate(() => window.__mt.addPair());
  await page.evaluate((p) => window.__mt.tap(1, p), shifted(WINGED_FIGURE.tipJoint, byWing!));
  await page.evaluate((p) => window.__mt.tap(2, p), shifted(WINGED_FIGURE.tipJoint, byTip!));
  const markedStep2 = await current(page);
  expect(markedStep2.pairs.map(({ on, of }) => [on?.file, of?.file])).toEqual([
    [0, 2],
    [1, 2],
  ]);

  await page.evaluate(() => window.__mt.fitMeeting());
  const fit2 = await current(page);
  expect(fit2.stage).toBe('fitted');
  await page.evaluate(() => window.__mt.confirmMeet());

  const base = await question(page, fit2.serial);
  expect(base).toMatchObject({ kind: 'up', role: 'base', file: 3 });
  await page.evaluate(() => window.__mt.confirmUp());
  const figure = await question(page, base.serial);
  expect(figure).toMatchObject({ kind: 'up', role: 'figure' });
  await page.evaluate(() => window.__mt.confirmUp());
  const meetQ = await question(page, figure.serial);
  expect(meetQ).toMatchObject({ kind: 'meet', about: 'base', stage: 'pairs' });
  await page.evaluate(() => window.__mt.confirmMeet());
  await page.evaluate(() => window.__mt.confirmMeet());
  await ended(page);

  const stats = await page.evaluate(() => window.__mt.state.stats!);
  expect(stats.choices.parts!.rotation).toBeDefined();
  expect(stats.choices.orientation.rotation).toEqual(stats.choices.parts!.rotation);
  expect(stats.choices.parts!.joints[1]!.ontoFiles).toEqual([0, 1]);
});
