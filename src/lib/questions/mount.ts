import {
  findSourcePreset,
  fromAxisAngle,
  IDENTITY,
  MAX_PAIRS,
  multiply,
  SOURCE_PRESETS,
  turnAngleDeg,
  UP_AXES,
  type Answer,
  type AskOptions,
  type AskUp,
  type AssemblyProgress,
  type Box,
  type Fit,
  type Hit,
  type IndexedMesh,
  type MeetAction,
  type MeetQuestion,
  type OrientationOptions,
  type PatchSummary,
  type Question,
  type Rotation,
  type Shown,
  type ShownPatch,
  type Target,
  type UpAxis,
  type UpQuestion,
} from '../index';
import {
  LIFT_STEP_MM,
  MOVE_STEPS_MM,
  partName,
  QUESTION_COPY,
  QUESTION_SENTENCES,
  TURN_STEP_DEG,
  TURN_STEPS_DEG,
  type QuestionCopy,
} from './copy';
import { ICONS } from './icons';
import { PAIR_COLOURS, QuestionScene } from './scene';

export { PAIR_COLOURS } from './scene';

/**
 * The question view (#119, design note `docs/design/questions-view.md`): what the page's `main.ts`
 * did at a question (#92, #93, #100), moved, so the page and a consumer such as the table's "add a
 * mini" dialog answer a conversion's questions with the same controls. The worker owns the marks
 * and decides every transform; the view draws what a `Question` says, sends what a finger did,
 * and shows what comes back.
 */

type Vec3 = [number, number, number];

/** A press is a tap when it moves no further and lasts no longer than this; else it orbits. _(proposals, #93)_ */
export const TAP_MAX_PX = 6;
export const TAP_MAX_MS = 400;
/** The brush: a dab every this many CSS pixels of a drag, this wide on the surface. _(proposals, patches §7.1)_ */
export const BRUSH_STEP_PX = 6;
export const BRUSH_RADIUS_MM = 1;
/** A finger held this long without moving turns the camera about the spot under it (#93). _(proposal)_ */
export const FOCUS_HOLD_MS = 500;
/** The width of the view's own panel over the scene, when no `controls` element is given: 22 rem, the page's done panel (#143, look-and-feel §7). _(proposal)_ */
export const PANEL_WIDTH_PX = 352;

/** A meet question as the view keeps it: the pairs without their triangles, which the scene has. */
export type AskedMeet = Omit<MeetQuestion, 'pairs'> & {
  pairs: { on: PatchSummary | null; of: PatchSummary | null }[];
  name: string;
  serial: number;
};
/** A question as the view keeps it: without its meshes, with the name of what it is about and a serial per conversion. */
export type AskedQuestion = (UpQuestion & { name: string; serial: number }) | AskedMeet;
export type GizmoMode = 'off' | 'translate' | 'rotate';
export type GizmoSpace = 'cut' | 'world';
export type SlideAxis = 'u' | 'v';

/**
 * At a meet question (#93, patches §7): the pair the next tap goes to, the flat-face toggle,
 * the brush and the eraser with its radius, the parts pulled apart, and the fitted-stage gizmo
 * and step sizes (#205). The marks themselves are the worker's.
 */
export interface MeetUi {
  pair: number;
  flat: boolean;
  brush: boolean;
  erase: boolean;
  brushRadiusMm: number;
  apart: boolean;
  orientGizmo: boolean;
  gizmoMode: GizmoMode;
  gizmoSpace: GizmoSpace;
  moveStepMm: number;
  turnStepDeg: number;
}
const meetUi = (): MeetUi => ({
  pair: 0,
  flat: false,
  brush: false,
  erase: false,
  brushRadiusMm: BRUSH_RADIUS_MM,
  apart: false,
  orientGizmo: false,
  gizmoMode: 'translate',
  gizmoSpace: 'cut',
  moveStepMm: LIFT_STEP_MM,
  turnStepDeg: TURN_STEP_DEG,
});

/** The brush size slider (#202): its smallest radius and its step... _(proposals)_ */
export const BRUSH_MIN_MM = 0.5;
export const BRUSH_STEP_MM = 0.5;
/** ...its largest radius, raised for a large model... _(proposal)_ */
export const BRUSH_MAX_MM = 10;
/** ...a model this many mm across or less keeps `BRUSH_RADIUS_MM` and `BRUSH_MAX_MM`... _(proposal)_ */
export const BRUSH_SCALE_ABOVE_MM = 50;
/** ...a larger one starts at one mm of radius per this many mm across, at most `BRUSH_DEFAULT_MAX_MM`... _(proposals)_ */
export const BRUSH_ACROSS_PER_MM = 40;
export const BRUSH_DEFAULT_MAX_MM = 20;
/** ...and its slider reaches this share of it across, at most `BRUSH_MAX_CAP_MM`. _(proposals)_ */
export const BRUSH_MAX_SHARE = 0.15;
export const BRUSH_MAX_CAP_MM = 40;

/** The brush's starting radius and the slider's largest for a question's box: small minis keep 1 mm. */
export function brushScaleFor(box: Box): { defaultMm: number; maxMm: number } {
  const across = Math.max(
    box.max[0] - box.min[0],
    box.max[1] - box.min[1],
    box.max[2] - box.min[2],
  );
  const defaultMm =
    across <= BRUSH_SCALE_ABOVE_MM
      ? BRUSH_RADIUS_MM
      : Math.min(
          BRUSH_DEFAULT_MAX_MM,
          Math.round(across / BRUSH_ACROSS_PER_MM / BRUSH_STEP_MM) * BRUSH_STEP_MM,
        );
  const maxMm = Math.max(
    BRUSH_MAX_MM,
    Math.min(BRUSH_MAX_CAP_MM, Math.ceil(across * BRUSH_MAX_SHARE)),
  );
  return { defaultMm, maxMm };
}

/** Pitch tips the mini towards the camera's default view (about scene x), roll to the side (about z). */
export type TurnAxis = 'pitch' | 'roll';
const TURN_AXES: Record<TurnAxis, Vec3> = {
  pitch: [1, 0, 0],
  roll: [0, 0, 1],
};
const ORIENT_AXES = {
  pitch: [1, 0, 0],
  roll: [0, 0, 1],
  turn: [0, 1, 0],
} as const satisfies Record<string, Vec3>;

/** What the view needs to word and answer one conversion's questions. */
export interface ConversionToAsk {
  /** The files' names in the order given to `convert` (`stl`, `secondStl`, `moreStl`). */
  names: readonly string[];
  /** The questions this conversion asks: what `convert` was given as `ask`. Decides which Confirm is the last. */
  ask: AskOptions;
  /** The orientation options the conversion was started with: what an untouched Confirm sends back. */
  orientation?: OrientationOptions;
  baseOrientation?: OrientationOptions;
  /** The source preset in force, by id; null or left out for none. */
  preset?: string | null;
}

export interface QuestionsOptions {
  /** The view's canvas fills this element: give it a size. */
  scene: HTMLElement;
  /** Where the controls go. Left out: a panel of the view's own over the scene's right edge. */
  controls?: HTMLElement;
  /**
   * Where Confirm goes, beside the consumer's own Cancel: a panel's footer (#144, design note
   * look-and-feel.md §4.5). Left out: at the end of the controls.
   */
  footer?: HTMLElement;
  /** Words and sentences to replace, field by field. */
  copy?: Partial<QuestionCopy>;
  /** Called after every change the view shows: a question arrived or was answered, a turn is tried, a tool toggled, a pair selected. */
  onChange?: (state: QuestionsState) => void;
}

export interface QuestionsState {
  /** The question on screen, without its meshes, with the name of what it is about and a serial per conversion. Null when none. */
  question: AskedQuestion | null;
  /** At a meet question: the pair the next tap goes to, the brush and the eraser, the parts pulled apart, the part the final view moves. */
  meet: MeetUi;
  /** The turn being tried out at an up question: scene axes, after the rotation asked about. */
  turn: { turn: Rotation | null; turnDeg: number };
  /** The source preset in force at the question, by id; null for none. */
  preset: string | null;
}

export interface QuestionsView {
  /** What is on screen: replaced, not changed, on every change. */
  readonly state: QuestionsState;
  /** Begins a conversion's questions and returns the callback for `convert`'s fourth argument. */
  start(conversion: ConversionToAsk): AskUp;
  /** The conversion ended (done, cancelled, failed): whatever is shown leaves the screen, every waiting call resolves. */
  end(): void;
  /** Resolves once every mesh of the question on screen has all its chunks (#108); they are drawn from the next frame. */
  drawn(): Promise<void>;
  /** The figures of the view's last frame, for live figures beside the consumer's own. */
  rendered(): { triangles: number; drawCalls: number };
  // The answers: each resolves when the question that comes back is on screen, at once for the
  // answer that ends the questions.
  /** At an up question: shows how the file stands with these options (left out: the proposal). */
  answerUp(options?: OrientationOptions): Promise<void>;
  /** At an up question: confirms, with these options or, left out, what is on screen, a turn being tried out included. */
  confirmUp(options?: OrientationOptions): void;
  /** At a question about a pair: the other file is the base. */
  swapAtQuestion(): Promise<void>;
  /** At the base's question: this file is the base, or null: none, the files are parts of one figure. */
  chooseBase(file: number | null): Promise<void>;
  /** At an up question: the source preset's way, or none; the question comes again. Throws for an unknown id. */
  setPreset(id: string | null): Promise<void>;
  /** At a meet question: a tap on `file` at `point`, file coordinates, on pair `pair` (left out: the one selected). */
  tap(file: number, point: Vec3, pair?: number, options?: { flat?: boolean }): Promise<void>;
  /** Brush dabs (or eraser dabs) of one drag on `file`, file coordinates. */
  brush(
    file: number,
    points: Vec3[],
    options?: { erase?: boolean; pair?: number; radiusMm?: number },
  ): Promise<void>;
  /** Toggles whole coplanar flat-face selection on taps. */
  setFlatFace(on: boolean): void;
  /** Sets the brush/eraser radius in mm. */
  setBrushRadius(mm: number): void;
  /** Selects the next pair, or one of the pairs: where the next tap goes. */
  addPair(): void;
  selectPair(k: number): void;
  /** Clears one pair, or everything: back to the proposal ("Start over"). */
  clearMarks(pair?: number): Promise<void>;
  undoMark(): Promise<void>;
  /** The pairs stop: put them together. The final view: back to the pairs. */
  fitMeeting(): Promise<void>;
  backToMarks(): Promise<void>;
  /** The final view: raises (positive) or lowers, slides, moves/rotates freely, resets, or lets tilt. */
  liftMeeting(mm: number): Promise<void>;
  turnMeeting(deg: number): Promise<void>;
  moveMeeting(delta: Vec3): Promise<void>;
  slideMeeting(axis: SlideAxis, mm: number): Promise<void>;
  rotateMeeting(rotation: Rotation): Promise<void>;
  resetMeeting(): Promise<void>;
  setTilt(mode: 'keep' | 'free' | null): Promise<void>;
  setGizmoMode(mode: GizmoMode): void;
  setGizmoSpace(space: GizmoSpace): void;
  setMoveStep(mm: number): void;
  setTurnStep(deg: number): void;
  /** Confirms the stop on screen: the pairs (put together), or the final view (go on). */
  confirmMeet(): Promise<void>;
  /** Sequential multi-part assembly (#204): pick starting part, pick next remaining part, or step back. */
  selectStartPart(file: number): Promise<void>;
  selectNextPart(file: number): Promise<void>;
  prevPart(): Promise<void>;
  /** Rotate the already-assembled group (or reset to auto orientation) during `parts` assembly (#212). */
  rotateAssembled(rotation: Rotation): Promise<void>;
  resetAssembledOrientation(): Promise<void>;
  setOrientGizmo(on: boolean): void;
  /** Any action at a meet question, as the worker takes it. */
  answerMeet(action: MeetAction): Promise<void>;
  /** What a tap at canvas point (x, y), CSS pixels, would hit; nothing is marked. */
  pickAt(x: number, y: number): Promise<Hit | null>;
  /** Where a file's point is on the canvas, CSS pixels from its corner. */
  screenOf(file: number, point: Vec3): [number, number] | null;
  /** At a meet question: the camera turns about the spot under (x, y), as a right-click does; resolves with what was hit. */
  focusAt(x: number, y: number): Promise<Hit | null>;
  /** At a meet question: the camera frames one file, as its Look at button does. */
  focusFile(file: number): void;
  /** At an up question: turns the meshes by `deg` about the scene's x (pitch) or z (roll) axis; a preview, nothing is sent until Confirm. */
  turn(axis: TurnAxis, deg: number): void;
  resetTurn(): void;
  /** The camera on a sphere around what is shown; the material drawn as lines. For screenshots and tools. */
  setCamera(azimuthDeg: number, elevationDeg: number, zoom: number): void;
  setWireframe(on: boolean): void;
  /** Releases the renderer, the listeners and the elements the view made. */
  dispose(): void;
}

/** The view's element ids are unique per document: one view at a time. */
let mounted = false;

/**
 * Mounts the question view into the consumer's elements: its own canvas into `scene`, its controls
 * into `controls` (or a panel of its own over the scene). The stylesheet is
 * `meshtavern-converter/questions.css`, imported once by the consumer after it links the theme's
 * `tokens.css` and `components.css` (#143): the controls are those components.
 */
export function mountQuestions(options: QuestionsOptions): QuestionsView {
  if (mounted) throw new Error('A question view is already mounted: one per document');
  mounted = true;
  return new View(options, () => (mounted = false));
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The element that holds a control's words beside its icon: its last child. */
const labelOf = (element: HTMLElement): HTMLElement => element.lastElementChild as HTMLElement;

/** An up axis as a button names it: +X, −X, … */
const axisLabel = (axis: UpAxis): string =>
  `${axis[0] === '-' ? '−' : '+'}${axis.slice(1).toUpperCase()}`;

/**
 * The controls, with the ids, attributes and nesting the page's index.html had (#92, #93), on the
 * table application's components (#143, design note look-and-feel.md §4.5): every control carries
 * its class of components.css, which the consumer links, so the view reads the same on the page
 * and in the application. The icons are inline SVG (icons.ts), decorative: the words name the
 * control, or its `aria-label` when it has none.
 */
function template(copy: QuestionCopy): string {
  const t = (key: keyof typeof QUESTION_COPY): string => escapeHtml(copy[key]);
  const turnGroups = (['pitch', 'roll'] as const)
    .map(
      (axis) =>
        `<div class="btn-group">${[-TURN_STEP_DEG, TURN_STEP_DEG]
          .map(
            (deg) =>
              `<button class="btn btn-sm" type="button" data-turn="${axis}" data-deg="${deg}">${deg < 0 ? ICONS['rotate-ccw'] : ''}${t(axis)} ${deg < 0 ? '−' : '+'}${TURN_STEP_DEG}°${deg > 0 ? ICONS['rotate-cw'] : ''}</button>`,
          )
          .join('')}</div>`,
    )
    .join('');
  const upButtons = UP_AXES.map(
    (axis) =>
      `<button class="btn btn-sm" type="button" data-up="${axis}" aria-pressed="false">${axisLabel(axis)}</button>`,
  ).join('');
  const moveSteps = MOVE_STEPS_MM.map(
    (step) =>
      `<button class="btn btn-sm" type="button" data-move-step="${step}" aria-pressed="${step === LIFT_STEP_MM}">${step} mm</button>`,
  ).join('');
  const turnSteps = TURN_STEPS_DEG.map(
    (step) =>
      `<button class="btn btn-sm" type="button" data-turn-step="${step}" aria-pressed="${step === TURN_STEP_DEG}">${step}°</button>`,
  ).join('');
  const meetTurns = [-1, 1]
    .map(
      (sign) =>
        `<button class="btn btn-sm" type="button" data-meet-turn="${sign}">${sign < 0 ? ICONS['rotate-ccw'] : ''}<span>${t('turn')} ${sign < 0 ? '−' : '+'}${TURN_STEP_DEG}°</span>${sign > 0 ? ICONS['rotate-cw'] : ''}</button>`,
    )
    .join('');
  const orientGroups = (['pitch', 'roll', 'turn'] as const)
    .map(
      (axis) =>
        `<div class="btn-group">${[-90, 90]
          .map(
            (deg) =>
              `<button class="btn btn-sm" type="button" data-orient-axis="${axis}" data-orient-deg="${deg}">${deg < 0 ? ICONS['rotate-ccw'] : ''}${t(axis)} ${deg < 0 ? '−' : '+'}90°${deg > 0 ? ICONS['rotate-cw'] : ''}</button>`,
          )
          .join('')}</div>`,
    )
    .join('');
  return `<section id="ask" aria-labelledby="ask-question" hidden>
<p id="ask-file" class="hint" hidden></p>
<p id="ask-question" class="question">${t('askUp')}</p>
<p id="ask-found" class="found"></p>
<p id="ask-warning" class="callout callout-warn" hidden>${ICONS['triangle-alert']}<span></span></p>
<label id="ask-base-choice" class="field" hidden><span>${t('base')}</span><select id="ask-base" class="input"></select></label>
<label class="field"><span>${t('source')}</span><select id="ask-source" class="input"></select></label>
<div class="field"><span id="ask-up-label">${t('upAxis')}</span><div id="ask-up" class="segmented" role="group" aria-labelledby="ask-up-label">${upButtons}</div></div>
<div class="field"><span id="ask-turn-label">${t('turn')}</span><div id="ask-turn" class="actions" role="group" aria-labelledby="ask-turn-label">${turnGroups}</div></div>
<label class="check"><input id="ask-turn-by-hand" type="checkbox" /> ${t('turnByHand')}</label>
<p id="ask-pending" class="hint" hidden></p>
<div class="actions"><button id="ask-set-down" class="btn btn-sm" type="button">${ICONS['arrow-down-to-line']}${t('askSetDown')}</button><button id="ask-reset" class="btn btn-sm btn-ghost" type="button">${t('askReset')}</button><button id="ask-swap" class="btn btn-sm" type="button" hidden>${t('swapPair')}</button></div>
<button id="ask-confirm" class="btn btn-primary mt-questions-confirm" type="button">${ICONS.check}<span></span></button>
</section>
<section id="meet" aria-labelledby="meet-question" hidden>
<p id="meet-step" class="hint" hidden></p>
<p id="meet-question" class="question"></p>
<ul id="meet-parts" class="parts" hidden></ul>
<div id="meet-orient" class="field" hidden><span id="meet-orient-label">${t('rotateAssembled')}</span><div class="actions" role="group" aria-labelledby="meet-orient-label">${orientGroups}<button id="meet-orient-reset" class="btn btn-sm btn-ghost" type="button" disabled>${t('askReset')}</button></div><label class="check"><input id="meet-orient-by-hand" type="checkbox" /> ${t('orientAssembledByHand')}</label></div>
<div id="meet-marking" data-stage="pairs">
<div id="meet-assembly" class="meet-assembly" hidden><label id="meet-start-field" class="field" hidden><span>${t('startPart')}</span><select id="meet-start" class="input"></select></label><label id="meet-next-field" class="field" hidden><span>${t('nextPart')}</span><select id="meet-next" class="input"></select></label></div>
<ul id="meet-pairs" class="pairs" aria-label="${t('pairs')}"></ul>
<p id="meet-hint" class="found"></p>
<div class="field"><span id="meet-tools-label">${t('marks')}</span><div id="meet-tools" class="actions" role="group" aria-labelledby="meet-tools-label"><button id="meet-add" class="btn btn-sm" type="button">${ICONS.plus}${t('addPair')}</button><button id="meet-flat" class="btn btn-sm" type="button" aria-pressed="false">${ICONS.layers}${t('flatFace')}</button><div class="btn-group"><button id="meet-brush" class="btn btn-sm" type="button" aria-pressed="false">${ICONS.paintbrush}${t('brush')}</button><button id="meet-erase" class="btn btn-sm" type="button" aria-pressed="false">${ICONS.eraser}${t('erase')}</button></div><button id="meet-undo" class="btn btn-sm btn-icon" type="button" aria-label="${t('undo')}" title="${t('undo')}">${ICONS['undo-2']}</button><button id="meet-clear" class="btn btn-sm" type="button">${t('startOver')}</button><button id="meet-apart" class="btn btn-sm" type="button" hidden>${ICONS['move-3d']}<span>${t('pullApart')}</span></button><button id="meet-prev" class="btn btn-sm btn-ghost" type="button" hidden>${t('prevPart')}</button></div></div>
<label id="meet-brush-size-field" class="field meet-brush-size" hidden><span>${t('brushSize')}: <strong id="meet-brush-size-value"></strong></span><input id="meet-brush-size" type="range" min="${BRUSH_MIN_MM}" max="${BRUSH_MAX_MM}" step="${BRUSH_STEP_MM}" value="${BRUSH_RADIUS_MM}" /></label>
</div>
<div id="meet-final" data-stage="fitted">
<p id="meet-placement" class="found"></p>
<div id="meet-adjust" class="meet-adjust" role="group" aria-label="${t('adjustMeeting')}">
<div class="meet-step-head"><span id="meet-gizmo-label">${t('gizmo')}</span><div id="meet-gizmo-mode" class="segmented" role="group" aria-labelledby="meet-gizmo-label"><button class="btn btn-sm" type="button" data-gizmo-mode="off" aria-pressed="false">${t('gizmoOff')}</button><button class="btn btn-sm" type="button" data-gizmo-mode="translate" aria-pressed="true">${t('gizmoMove')}</button><button class="btn btn-sm" type="button" data-gizmo-mode="rotate" aria-pressed="false">${t('gizmoRotate')}</button></div><div id="meet-gizmo-space" class="segmented" role="group" aria-label="${t('gizmoAxes')}"><button class="btn btn-sm" type="button" data-gizmo-space="cut" aria-pressed="true">${t('axesCutPlane')}</button><button class="btn btn-sm" type="button" data-gizmo-space="world" aria-pressed="false">${t('axesWorld')}</button></div></div>
<div class="meet-step-head"><span id="meet-move-step-label">${t('move')}</span><div id="meet-move-step" class="segmented" role="group" aria-labelledby="meet-move-step-label">${moveSteps}</div></div>
<div class="actions"><div class="btn-group"><button class="btn btn-sm" type="button" data-meet-lift="1">${ICONS['arrow-up']}<span>${t('raise')} ${LIFT_STEP_MM} mm</span></button><button class="btn btn-sm" type="button" data-meet-lift="-1">${ICONS['arrow-down']}<span>${t('lower')} ${LIFT_STEP_MM} mm</span></button></div><div class="btn-group" role="group" aria-label="${t('slideInPlane')}"><button class="btn btn-sm" type="button" data-meet-slide="u:-1">${ICONS['arrow-left']}<span>${t('slideLeft')}</span></button><button class="btn btn-sm" type="button" data-meet-slide="u:1"><span>${t('slideRight')}</span>${ICONS['arrow-right']}</button><button class="btn btn-sm" type="button" data-meet-slide="v:-1">${ICONS['arrow-up']}<span>${t('slideBack')}</span></button><button class="btn btn-sm" type="button" data-meet-slide="v:1">${ICONS['arrow-down']}<span>${t('slideForward')}</span></button></div></div>
<div class="meet-step-head"><span id="meet-turn-step-label">${t('turn')}</span><div id="meet-turn-step" class="segmented" role="group" aria-labelledby="meet-turn-step-label">${turnSteps}</div></div>
<div class="actions"><div class="btn-group">${meetTurns}</div><button id="meet-tilt" class="btn btn-sm" type="button" hidden></button><button id="meet-reset-fit" class="btn btn-sm btn-ghost" type="button" disabled>${t('resetToFit')}</button></div>
</div>
<div class="actions"><button id="meet-back" class="btn btn-sm btn-ghost" type="button">${t('backToMarking')}</button></div>
</div>
<div id="meet-look" class="field"><span id="meet-view-label">${t('lookAt')}</span><div id="meet-view" class="actions" role="group" aria-labelledby="meet-view-label"></div><p id="meet-view-hint" class="hint">${t('viewHint')}</p></div>
<button id="meet-confirm" class="btn btn-primary mt-questions-confirm" type="button">${ICONS.check}<span></span></button>
</section>`;
}

/** A finger or a button held on the canvas. */
interface Press {
  id: number;
  button: number;
  x: number;
  y: number;
  at: number;
  last: [number, number] | null;
  /** Set once a held finger turned the camera: its release is no tap. */
  focused: boolean;
  hold: number;
}

/** A patch's summary, without its triangles. */
const summaryOf = ({ file, areaMm2, centre, normal, flatness }: PatchSummary): PatchSummary => ({
  file,
  areaMm2,
  centre,
  normal,
  flatness,
});

class View implements QuestionsView {
  private readonly copy: QuestionCopy;
  private readonly scene: QuestionScene;
  private readonly hosts: HTMLElement[];
  /** The view's own panel, when no `controls` element was given. */
  private readonly panel: HTMLElement | null;
  /** The consumer's footer that holds the two Confirm buttons, when one was given. */
  private readonly footer: HTMLElement | null;
  private readonly onChange: ((state: QuestionsState) => void) | undefined;
  private readonly ask: {
    file: HTMLElement;
    section: HTMLElement;
    found: HTMLElement;
    warning: HTMLElement;
    up: HTMLElement;
    turn: HTMLElement;
    turnByHand: HTMLInputElement;
    pending: HTMLElement;
    setDown: HTMLButtonElement;
    reset: HTMLButtonElement;
    swap: HTMLButtonElement;
    confirm: HTMLButtonElement;
    baseChoice: HTMLElement;
    base: HTMLSelectElement;
    source: HTMLSelectElement;
  };
  private readonly meetInputs: {
    section: HTMLElement;
    step: HTMLElement;
    question: HTMLElement;
    parts: HTMLElement;
    orient: HTMLElement;
    orientReset: HTMLButtonElement;
    orientByHand: HTMLInputElement;
    marking: HTMLElement;
    assembly: HTMLElement;
    startField: HTMLElement;
    start: HTMLSelectElement;
    nextField: HTMLElement;
    next: HTMLSelectElement;
    pairs: HTMLElement;
    hint: HTMLElement;
    add: HTMLButtonElement;
    flat: HTMLButtonElement;
    brush: HTMLButtonElement;
    erase: HTMLButtonElement;
    brushSizeField: HTMLElement;
    brushSize: HTMLInputElement;
    brushSizeValue: HTMLElement;
    undo: HTMLButtonElement;
    clear: HTMLButtonElement;
    apart: HTMLButtonElement;
    prev: HTMLButtonElement;
    final: HTMLElement;
    placement: HTMLElement;
    adjust: HTMLElement;
    gizmoMode: HTMLElement;
    gizmoSpace: HTMLElement;
    moveStep: HTMLElement;
    turnStep: HTMLElement;
    tilt: HTMLButtonElement;
    resetFit: HTMLButtonElement;
    back: HTMLButtonElement;
    view: HTMLElement;
    confirm: HTMLButtonElement;
  };

  /** The conversion asking, as `start` was given it. */
  private conversion: ConversionToAsk = { names: [], ask: {} };
  private question: AskedQuestion | null = null;
  private meet: MeetUi = meetUi();
  private brushMaxMm = BRUSH_MAX_MM;
  private turned: QuestionsState['turn'] = { turn: null, turnDeg: 0 };
  private preset: string | null = null;
  private current: QuestionsState;

  /**
   * The questions of a conversion (#92 design note §6, #93 §6): what the worker sent about each
   * file, kept until the last question is confirmed, and the answer the view owes it.
   */
  private readonly asking = {
    /** The welded meshes the worker sent, by file: each travels once per conversion. */
    meshes: [] as (IndexedMesh | undefined)[],
    /** Whether the scene shows a question's meshes, and what the camera last framed. */
    shown: false,
    framed: '',
    /** Answers the question on screen; null when none waits. */
    answer: null as ((answer: Answer) => void) | null,
    /**
     * The options the up question on screen was resolved from, as the worker has them: what
     * Confirm sends when nothing is being turned. `key` says for which role and file.
     */
    options: {} as OrientationOptions,
    key: '',
    /** The options the conversion started with; after a swap every question starts from the proposal. */
    sent: { orientation: {}, baseOrientation: {} } as {
      orientation: OrientationOptions;
      baseOrientation: OrientationOptions;
    },
    swapped: false,
    /** Whether the assembled group was rotated during `parts` assembly (#212). */
    partsRotated: false,
    /** At a meet question: the patches of its pairs, for the scene (#93). */
    patches: [] as { on: ShownPatch | null; of: ShownPatch | null }[],
    serial: 0,
    /** Calls waiting for the next question on screen. */
    waiters: [] as (() => void)[],
  };
  /** Brush dabs waiting to be sent: one `brush` action per frame, while no answer is on its way. */
  private readonly brushing = { dabs: [] as Target[], frame: 0 };
  /** Fingers and buttons on the canvas: one paints with the brush on, two orbit. */
  private readonly pointers = new Set<number>();
  private press: Press | null = null;
  private readonly onWindowBlur = (): void => {
    this.pointers.clear();
    if (this.press) clearTimeout(this.press.hold);
    this.press = null;
  };

  constructor(
    options: QuestionsOptions,
    private readonly released: () => void,
  ) {
    this.copy = { ...QUESTION_COPY, ...QUESTION_SENTENCES, ...options.copy };
    this.onChange = options.onChange;
    const sceneHost = options.scene;
    this.panel = options.controls ? null : document.createElement('div');
    const controls = options.controls ?? this.panel!;
    if (this.panel) {
      this.panel.className = 'panel mt-questions-panel';
      sceneHost.append(this.panel);
    }
    sceneHost.classList.add('mt-questions', 'mt-questions-scene');
    controls.classList.add('mt-questions', 'mt-questions-controls');
    this.hosts = [sceneHost, controls];
    // The chips' colours, from the one list the scene draws the patches with.
    for (const host of this.hosts)
      PAIR_COLOURS.forEach((colour, k) =>
        host.style.setProperty(`--pair-${k + 1}`, `#${colour.toString(16).padStart(6, '0')}`),
      );
    controls.innerHTML = template(this.copy);
    const $ = <E extends HTMLElement>(selector: string): E => controls.querySelector<E>(selector)!;
    this.ask = {
      section: $('#ask'),
      file: $('#ask-file'),
      found: $('#ask-found'),
      warning: $('#ask-warning'),
      up: $('#ask-up'),
      turn: $('#ask-turn'),
      turnByHand: $('#ask-turn-by-hand'),
      pending: $('#ask-pending'),
      setDown: $('#ask-set-down'),
      reset: $('#ask-reset'),
      swap: $('#ask-swap'),
      confirm: $('#ask-confirm'),
      baseChoice: $('#ask-base-choice'),
      base: $('#ask-base'),
      source: $('#ask-source'),
    };
    this.meetInputs = {
      section: $('#meet'),
      step: $('#meet-step'),
      question: $('#meet-question'),
      parts: $('#meet-parts'),
      orient: $('#meet-orient'),
      orientReset: $('#meet-orient-reset'),
      orientByHand: $('#meet-orient-by-hand'),
      marking: $('#meet-marking'),
      assembly: $('#meet-assembly'),
      startField: $('#meet-start-field'),
      start: $('#meet-start'),
      nextField: $('#meet-next-field'),
      next: $('#meet-next'),
      pairs: $('#meet-pairs'),
      hint: $('#meet-hint'),
      add: $('#meet-add'),
      flat: $('#meet-flat'),
      brush: $('#meet-brush'),
      erase: $('#meet-erase'),
      brushSizeField: $('#meet-brush-size-field'),
      brushSize: $('#meet-brush-size'),
      brushSizeValue: $('#meet-brush-size-value'),
      undo: $('#meet-undo'),
      clear: $('#meet-clear'),
      apart: $('#meet-apart'),
      prev: $('#meet-prev'),
      final: $('#meet-final'),
      placement: $('#meet-placement'),
      adjust: $('#meet-adjust'),
      gizmoMode: $('#meet-gizmo-mode'),
      gizmoSpace: $('#meet-gizmo-space'),
      moveStep: $('#meet-move-step'),
      turnStep: $('#meet-turn-step'),
      tilt: $('#meet-tilt'),
      resetFit: $('#meet-reset-fit'),
      back: $('#meet-back'),
      view: $('#meet-view'),
      confirm: $('#meet-confirm'),
    };
    // Confirm moves into the consumer's footer, after what it holds; it then shows with its section.
    this.footer = options.footer ?? null;
    if (this.footer) {
      this.footer.classList.add('mt-questions');
      this.footer.append(this.ask.confirm, this.meetInputs.confirm);
      // Hidden until a question shows them: the footer holds the consumer's own buttons before it.
      this.ask.confirm.hidden = true;
      this.meetInputs.confirm.hidden = true;
    }
    this.scene = new QuestionScene(sceneHost);
    this.current = this.snapshot();
    this.wireAsk();
    this.wireMeet();
    this.wireCanvas();
  }

  get state(): QuestionsState {
    return this.current;
  }

  private snapshot(): QuestionsState {
    return {
      question: this.question,
      meet: this.meet,
      turn: this.turned,
      preset: this.preset,
    };
  }

  /** A fresh state for the consumer, after the view updated its elements and its scene. */
  private emit(): void {
    this.current = this.snapshot();
    this.onChange?.(this.current);
  }

  private setMeet(changes: Partial<MeetUi>): void {
    this.meet = { ...this.meet, ...changes };
  }

  start(conversion: ConversionToAsk): AskUp {
    this.conversion = conversion;
    Object.assign(this.asking, {
      meshes: [],
      shown: false,
      framed: '',
      answer: null,
      key: '',
      sent: {
        orientation: conversion.orientation ?? {},
        baseOrientation: conversion.baseOrientation ?? {},
      },
      swapped: false,
      partsRotated: false,
      patches: [],
      serial: 0,
    });
    this.question = null;
    this.meet = meetUi();
    this.brushMaxMm = BRUSH_MAX_MM;
    this.turned = { turn: null, turnDeg: 0 };
    this.preset = conversion.preset ?? null;
    this.current = this.snapshot();
    return (question) => this.asked(question);
  }

  end(): void {
    // Cancelled or failed at a question: its meshes leave the screen too.
    this.asking.answer = null;
    this.question = null;
    this.meet = meetUi();
    this.scene.setBrush(false);
    this.brushing.dabs.length = 0;
    if (this.asking.shown) this.giveUpQuestion();
    if (this.ask.turnByHand.checked) {
      this.ask.turnByHand.checked = false;
      this.scene.setTurnGizmo(null);
    }
    this.showTurn(null);
    this.showQuestion();
    this.emit();
    for (const waiter of this.asking.waiters.splice(0)) waiter();
  }

  drawn(): Promise<void> {
    return this.scene.chunksAdded();
  }

  rendered(): { triangles: number; drawCalls: number } {
    return this.scene.info;
  }

  /** The question on screen when it is an up question. */
  private upQuestion(): (AskedQuestion & { kind: 'up' }) | null {
    const question = this.question;
    return question?.kind === 'up' ? question : null;
  }
  /** The question on screen when it is a meet question. */
  private meetQuestion(): (AskedQuestion & { kind: 'meet' }) | null {
    const question = this.question;
    return question?.kind === 'meet' ? question : null;
  }

  /** A file's name as the conversion gave it. */
  private nameOf(file: number | null): string {
    return file === null ? '' : (this.conversion.names[file] ?? `file ${file + 1}`);
  }

  /**
   * What the scene draws at a question: each entry of `shown` with the mesh the worker sent. The
   * camera frames it anew when other files are shown, or the figure is laid beside its base: not
   * when the same files only move a little, so a change tried out is seen from where the person
   * looked.
   */
  private drawShown(shown: readonly Shown[], box: Box, layout = ''): void {
    const entries = shown.flatMap((entry) => {
      const mesh = this.asking.meshes[entry.file];
      return mesh ? [{ ...entry, mesh }] : [];
    });
    // ...or when what is shown grew or shrank by half or more (a part joined from far away).
    const across = Math.max(...box.max.map((max, k) => max - box.min[k]!));
    const scale = Math.round(Math.log2(Math.max(across, 1)));
    const framing = `${entries.map((entry) => entry.file).join(',')}${layout}:${scale}`;
    this.scene.showShown(entries, box, framing !== this.asking.framed);
    this.asking.framed = framing;
    this.asking.shown = true;
  }

  /** The worker's question: the meshes to the scene, the words to the controls, and wait for the person. */
  private asked(question: Question): Promise<Answer> {
    const asking = this.asking;
    return new Promise((resolve) => {
      for (const { file, mesh } of question.meshes) asking.meshes[file] = mesh;
      asking.answer = resolve;
      if (question.kind === 'up') {
        const key = `${question.role}:${question.file}`;
        if (key !== asking.key) {
          asking.key = key;
          const sent = asking.swapped
            ? {}
            : question.role === 'base'
              ? asking.sent.baseOrientation
              : asking.sent.orientation;
          asking.options =
            question.role !== 'base' && asking.partsRotated && question.reason === 'chosen'
              ? { rotation: question.orientation.rotation }
              : sent;
        }
        const name =
          question.role === 'base'
            ? this.nameOf(question.file)
            : question.roles.figureFiles.map((file) => this.nameOf(file)).join(' + ');
        this.question = {
          ...question,
          meshes: [],
          name,
          serial: ++asking.serial,
        };
      } else {
        if (question.about === 'parts')
          asking.partsRotated = Boolean(question.assembly?.assembledRotated);
        const before = this.question;
        const stepChanged =
          before?.kind !== 'meet' ||
          before.about !== question.about ||
          before.assembly?.step !== question.assembly?.step ||
          before.assembly?.next !== question.assembly?.next ||
          before.assembly?.assembled[0] !== question.assembly?.assembled[0];
        // A new meeting starts with the first pair selected and the tools off.
        if (before?.kind !== 'meet' || before.about !== question.about) {
          // The parts start laid apart, as a figure beside its base (PM decision 2026-10-01).
          const scale = brushScaleFor(question.box);
          this.brushMaxMm = scale.maxMm;
          this.meet = {
            ...meetUi(),
            brushRadiusMm: scale.defaultMm,
            apart: question.about === 'parts',
          };
          this.scene.setBrush(false);
        } else if (stepChanged) {
          const scale = brushScaleFor(question.box);
          this.brushMaxMm = scale.maxMm;
          this.setMeet({
            pair: 0,
            brush: false,
            erase: false,
            orientGizmo: false,
            brushRadiusMm: Math.min(this.meet.brushRadiusMm, scale.maxMm),
          });
          this.scene.setBrush(false);
        }
        if (question.proposed) this.setMeet({ pair: 0 });
        asking.patches = question.pairs;
        const figure = question.roles.figureFiles.map((file) => this.nameOf(file)).join(' + ');
        const name =
          question.about === 'base'
            ? `${figure} + ${this.nameOf(question.roles.baseFile)}`
            : figure;
        const pairs = question.pairs.map(({ on, of }) => ({
          on: on && summaryOf(on),
          of: of && summaryOf(of),
        }));
        this.question = {
          ...question,
          meshes: [],
          pairs,
          name,
          serial: ++asking.serial,
        };
      }
      this.showTurn(null);
      this.showQuestion();
      this.emit();
      for (const waiter of asking.waiters.splice(0)) waiter();
      // Dabs painted while the worker answered go now.
      if (question.kind === 'meet' && this.brushing.dabs.length > 0) this.flushBrush();
    });
  }

  /** Whether confirming this question ends the questions: what follows depends on what is asked. */
  private lastQuestion(question: AskedQuestion): boolean {
    const asks = this.conversion.ask;
    const { up, baseUp, meet } = {
      up: asks.up !== false,
      baseUp: asks.baseUp !== false,
      meet: asks.meet !== false,
    };
    const withBase = question.roles.baseFile !== null;
    if (question.kind === 'meet') {
      if (
        question.about === 'parts' &&
        question.assembly &&
        question.assembly.step < question.assembly.totalSteps
      )
        return false;
      return question.about === 'base' || (withBase ? !baseUp && !up && !meet : !up);
    }
    if (question.role === 'base') return !up && !meet;
    if (question.role === 'figure') return !meet;
    return true;
  }

  /** Whether the axis comes from the source preset: one is set, and these options choose no axis or turn. */
  private upFromPreset(options: OrientationOptions): boolean {
    return this.preset !== null && options.up === undefined && options.rotation === undefined;
  }

  /** The controls and the scene, for the question on screen; both sections hidden without one. */
  private showQuestion(): void {
    const question = this.question;
    this.ask.section.hidden = question?.kind !== 'up';
    this.meetInputs.section.hidden = question?.kind !== 'meet';
    if (this.footer) {
      this.ask.confirm.hidden = this.ask.section.hidden;
      this.meetInputs.confirm.hidden = this.meetInputs.section.hidden;
    }
    if (!question) {
      this.scene.setFitGizmo(null);
      return;
    }
    const { copy } = this;
    const ask = this.ask;
    const names = this.conversion.names;
    const confirmLabel = (label: string): string =>
      this.lastQuestion(question) ? copy.confirmUp : label;
    if (question.kind === 'up') {
      this.scene.setFitGizmo(null);
      this.drawShown(question.shown, question.box);
      this.scene.setPatches([]);
      const file = copy.describeAskedFile(question.role, question.name);
      ask.file.hidden = file === null;
      ask.file.textContent = file ?? '';
      ask.found.textContent = copy.describeUp(question, this.upFromPreset(this.asking.options));
      // The base's question is where the roles are confirmed: the warning of the guess goes there.
      const warning =
        question.role === 'base' ? copy.describePairWarning(question.warnings, 'question') : null;
      ask.warning.hidden = warning === null;
      labelOf(ask.warning).textContent = warning ?? '';
      for (const button of ask.up.querySelectorAll<HTMLButtonElement>('[data-up]')) {
        button.setAttribute('aria-pressed', String(button.dataset.up === question.orientation.up));
      }
      ask.source.value = this.preset ?? '';
      ask.swap.hidden = question.role === 'mini' || names.length !== 2;
      // Which file is the base, or none (#93): at the base's question, or for parts without one.
      const choosesBase =
        names.length >= 2 &&
        (question.role === 'base' ||
          (question.role === 'mini' && question.roles.baseFile === null));
      ask.baseChoice.hidden = !choosesBase;
      if (choosesBase) {
        ask.base.replaceChildren(
          ...names.map((name, file) => new Option(partName(name), String(file))),
          new Option(copy.noBase, ''),
        );
        ask.base.value = String(question.roles.baseFile ?? '');
      }
      labelOf(ask.confirm).textContent =
        question.role === 'base'
          ? confirmLabel(copy.confirmBaseUp)
          : question.role === 'figure'
            ? confirmLabel(copy.confirmFigureUp)
            : copy.confirmUp;
      return;
    }
    const meet = this.meetInputs;
    const assembly = question.about === 'parts' ? (question.assembly ?? null) : null;
    // Where the parts meet (#93, patches §7, #204): the pairs with the parts apart, then put together.
    const pairsStop = question.stage === 'pairs';
    const pulled = pairsStop && this.showsApart(question) && question.apart;
    this.drawShown(
      pulled ? pulled.shown : question.shown,
      pulled ? pulled.box : question.box,
      `:${question.stage}${pulled ? ':apart' : ''}`,
    );
    this.showViewButtons(pulled ? pulled.shown : question.shown, assembly);
    this.scene.setPatches(
      this.asking.patches.flatMap(({ on, of }, pair) =>
        [on, of].flatMap((side) =>
          side
            ? [
                {
                  file: side.file,
                  triangles: side.triangles,
                  pair,
                  proposed: question.proposed,
                },
                ...(side.parts ?? []).map((extra) => ({
                  file: extra.file,
                  triangles: extra.triangles,
                  pair,
                  proposed: question.proposed,
                })),
              ]
            : [],
        ),
      ),
    );
    meet.step.hidden = !assembly || assembly.totalSteps <= 1;
    meet.step.textContent =
      assembly && assembly.totalSteps > 1
        ? copy.describeAssemblyStep(assembly, question.stage, this.nameOf(assembly.next))
        : '';
    meet.question.textContent = pairsStop
      ? copy.askPairs
      : question.about === 'parts'
        ? copy.askParts
        : copy.askMeet;
    meet.orient.hidden = question.about !== 'parts';
    meet.orientReset.disabled = !assembly?.assembledRotated;
    meet.orientByHand.checked = this.meet.orientGizmo;
    meet.marking.hidden = !pairsStop;
    meet.final.hidden = pairsStop;
    this.scene.setBrush(pairsStop && !this.meet.orientGizmo && this.meet.brush);
    if (!pairsStop) this.brushing.dabs.length = 0;
    const adjustable =
      !pairsStop && (question.about !== 'parts' || this.movingPart(question) !== null);
    if (question.about === 'parts' && assembly && this.meet.orientGizmo) {
      const targetFiles = pairsStop ? assembly.assembled : [...assembly.assembled, assembly.next];
      this.scene.setFitGizmo({
        files: targetFiles,
        pivot: this.scene.centerOfFiles(targetFiles) ?? [0, 0, 0],
        normal: [0, 1, 0],
        u: [1, 0, 0],
        v: [0, 0, 1],
        mode: 'rotate',
        space: 'world',
        onChange: ({ rotate }) => {
          if (rotate) void this.rotateAssembled(rotate);
        },
      });
    } else if (adjustable && question.fitFrame && this.meet.gizmoMode !== 'off') {
      this.scene.setFitGizmo({
        ...question.fitFrame,
        mode: this.meet.gizmoMode,
        space: this.meet.gizmoSpace,
        onChange: (delta) => void this.nudge(delta),
      });
    } else {
      this.scene.setFitGizmo(null);
    }
    // The parts' lines: at the final view of the parts a line selects what Raise, Lower and Turn move.
    meet.parts.hidden = question.about !== 'parts';
    if (question.about === 'parts') {
      const touching = new Set(
        question.proposed ? question.pairs.flatMap(({ on, of }) => [on?.file, of?.file]) : [],
      );
      const orderedParts = assembly
        ? [
            ...assembly.assembled,
            assembly.next,
            ...assembly.remaining.filter((file) => file !== assembly.next),
          ]
            .map((file) => question.parts.find((part) => part.file === file))
            .filter((part): part is NonNullable<typeof part> => Boolean(part))
        : question.parts;
      meet.parts.replaceChildren(
        ...orderedParts.map((part) => {
          const item = document.createElement('li');
          const isWaiting =
            assembly !== null &&
            part.file !== assembly.next &&
            !assembly.assembled.includes(part.file);
          const apartFile =
            question.proposed &&
            part.source === 'files' &&
            !touching.has(part.file) &&
            (assembly === null || part.file === assembly.next);
          item.textContent = copy.describePart(part, this.nameOf(part.file), apartFile, isWaiting);
          if (assembly && assembly.totalSteps > 1) {
            item.toggleAttribute('data-selected', part.file === assembly.next);
          }
          if (pairsStop && isWaiting) {
            item.dataset.part = String(part.file);
            item.addEventListener('click', () => void this.selectNextPart(part.file));
          }
          return item;
        }),
      );
    }
    if (pairsStop) {
      const showStart = assembly !== null && assembly.step === 1 && assembly.totalSteps > 1;
      const showNext = assembly !== null && assembly.remaining.length > 1;
      meet.assembly.hidden = !showStart && !showNext;
      meet.startField.hidden = !showStart;
      if (showStart) {
        meet.start.replaceChildren(
          ...question.roles.figureFiles.map(
            (file) => new Option(partName(this.nameOf(file)), String(file)),
          ),
        );
        meet.start.value = String(assembly.assembled[0]!);
      }
      meet.nextField.hidden = !showNext;
      if (showNext) {
        meet.next.replaceChildren(
          ...assembly.remaining.map(
            (file) => new Option(partName(this.nameOf(file)), String(file)),
          ),
        );
        meet.next.value = String(assembly.next);
      }
      meet.prev.hidden = !(assembly !== null && assembly.step > 1);
      this.showPairChips(question);
      const unplaced = this.unplacedParts(question);
      meet.hint.textContent = copy.describePairs(question);
      // Parts laid out for print have no place of their own to show.
      meet.apart.hidden =
        question.about !== 'parts' || !question.apart || question.inPlace === false;
      labelOf(meet.apart).textContent = this.meet.apart ? copy.showInPlace : copy.pullApart;
      meet.flat.setAttribute('aria-pressed', String(this.meet.flat));
      meet.brush.setAttribute('aria-pressed', String(this.meet.brush));
      meet.erase.setAttribute('aria-pressed', String(this.meet.erase));
      meet.brushSizeField.hidden = !this.meet.brush;
      meet.brushSize.max = String(this.brushMaxMm);
      meet.brushSize.value = String(this.meet.brushRadiusMm);
      meet.brushSizeValue.textContent = `${this.meet.brushRadiusMm} mm`;
      meet.add.disabled =
        question.pairs.length >= MAX_PAIRS || this.meet.pair >= question.pairs.length;
      meet.undo.disabled = question.proposed && question.marks === null;
      meet.clear.disabled = question.proposed;
      labelOf(meet.confirm).textContent = copy.confirmPairs;
      // A pair with one side marked is not a pair yet; a kit laid out for print is a pile until
      // the active part is marked.
      meet.confirm.disabled =
        unplaced > 0 || question.pairs.some(({ on, of }) => (on === null) !== (of === null));
      return;
    }
    const placement = question.placement;
    meet.placement.hidden = question.about !== 'base' || !placement;
    // During a conversion the base file's units are not known yet: the placement is said in them.
    meet.placement.textContent = placement ? copy.describePlacement(placement) : '';
    // Raise, Lower, Slide, Turn and Gizmo move a marked part, or the automatic placement on a base (§15 Q7, #205).
    const fit = this.fitOf(question);
    meet.adjust.hidden = !adjustable;
    for (const button of meet.gizmoMode.querySelectorAll<HTMLButtonElement>('[data-gizmo-mode]'))
      button.setAttribute('aria-pressed', String(button.dataset.gizmoMode === this.meet.gizmoMode));
    meet.gizmoSpace.hidden = this.meet.gizmoMode === 'off';
    for (const button of meet.gizmoSpace.querySelectorAll<HTMLButtonElement>('[data-gizmo-space]'))
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.gizmoSpace === this.meet.gizmoSpace),
      );
    for (const button of meet.moveStep.querySelectorAll<HTMLButtonElement>('[data-move-step]'))
      button.setAttribute(
        'aria-pressed',
        String(Number(button.dataset.moveStep) === this.meet.moveStepMm),
      );
    for (const button of meet.turnStep.querySelectorAll<HTMLButtonElement>('[data-turn-step]'))
      button.setAttribute(
        'aria-pressed',
        String(Number(button.dataset.turnStep) === this.meet.turnStepDeg),
      );
    for (const button of meet.adjust.querySelectorAll<HTMLButtonElement>('[data-meet-lift]')) {
      const sign = Number(button.dataset.meetLift);
      button.querySelector('span')!.textContent =
        `${sign > 0 ? copy.raise : copy.lower} ${this.meet.moveStepMm} mm`;
    }
    for (const button of meet.adjust.querySelectorAll<HTMLButtonElement>('[data-meet-turn]')) {
      const sign = Number(button.dataset.meetTurn);
      button.querySelector('span')!.textContent =
        `${copy.turn} ${sign < 0 ? '−' : '+'}${this.meet.turnStepDeg}°`;
    }
    meet.tilt.hidden = fit === null;
    meet.tilt.textContent = fit?.kept === 'free' ? copy.keepUpright : copy.letTilt;
    meet.resetFit.disabled = !question.fitFrame?.tweaked;
    meet.confirm.disabled = false;
    labelOf(meet.confirm).textContent =
      question.about === 'parts'
        ? assembly && assembly.step < assembly.totalSteps
          ? copy.confirmNextPart
          : confirmLabel(copy.confirmParts)
        : copy.confirmUp;
  }

  /** One chip per pair at the pairs stop, in the pair's colour; the selected one takes the next tap. */
  private showPairChips(question: AskedMeet): void {
    // A chip for each pair, and one for a new pair once Add a pair selected it; none before anything is marked.
    const count = Math.min(
      MAX_PAIRS,
      question.pairs.length +
        (question.pairs.length > 0 && this.meet.pair >= question.pairs.length ? 1 : 0),
    );
    const side = (patch: PatchSummary | null, index: number, which: 'on' | 'of'): string => {
      if (!patch) return '…';
      const shown = this.asking.patches[index]?.[which];
      if (which === 'on' && shown?.parts && shown.parts.length > 0) return this.copy.assembled;
      return partName(this.nameOf(patch.file));
    };
    const chips: HTMLElement[] = [];
    for (let k = 0; k < count; k++) {
      const pair = question.pairs[k];
      const item = document.createElement('li');
      item.style.setProperty('--chip-color', `var(--pair-${(k % MAX_PAIRS) + 1})`);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.dataset.pair = String(k);
      chip.setAttribute('aria-pressed', String(k === this.meet.pair));
      const dot = document.createElement('span');
      dot.className = 'chip-dot';
      chip.append(
        dot,
        `${k + 1}  ${side(pair?.on ?? null, k, 'on')} · ${side(pair?.of ?? null, k, 'of')}${question.proposed && pair ? `  ${this.copy.proposed}` : ''}`,
      );
      chip.addEventListener('click', () => this.selectPair(k));
      item.append(chip);
      // A proposed pair can be dropped too: the rest of the proposal stays, to edit.
      if (pair) {
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'btn btn-ghost btn-sm btn-icon chip-clear';
        clear.setAttribute('aria-label', `${this.copy.clearPair} ${k + 1}`);
        clear.innerHTML = ICONS.x;
        clear.addEventListener('click', () => void this.sendMeet({ do: 'clear', pair: k }));
        item.append(clear);
      }
      chips.push(item);
    }
    this.meetInputs.pairs.replaceChildren(...chips);
  }

  /** The part Raise, Lower and Turn move at the final view of the parts: the step's part, once marked (#204). */
  private movingPart(question: AskedMeet): number | null {
    const next = question.assembly?.next;
    return question.parts.find((part) => part.file === next)?.source === 'marked' ? next! : null;
  }

  /** How the marked placement on screen was fitted: the meeting's, or the moving part's; null when nothing is marked. */
  private fitOf(question: AskedMeet): Fit | null {
    if (question.about === 'base') return question.placement?.marks?.fit ?? null;
    const part = this.movingPart(question);
    return question.parts.find((entry) => entry.file === part)?.joint?.fit ?? null;
  }

  /** Whether the pairs stop shows the parts apart: as the person chose, always for parts laid out for print. */
  private showsApart(question: AskedMeet): boolean {
    return this.meet.apart || question.inPlace === false;
  }

  /**
   * The step's part of a kit laid out for print while no complete pair places it: it lies at the
   * origin, piled on the body. Zero for every other question.
   */
  private unplacedParts(question: AskedMeet): number {
    if (question.about !== 'parts' || question.inPlace !== false) return 0;
    return question.pairs.some(({ on, of }) => on && of) ? 0 : 1;
  }

  selectPair(k: number): void {
    const question = this.meetQuestion();
    if (!question) return;
    this.setMeet({
      pair: Math.max(0, Math.min(k, question.pairs.length, MAX_PAIRS - 1)),
    });
    this.showQuestion();
    this.emit();
  }

  addPair(): void {
    this.selectPair(this.meetQuestion()?.pairs.length ?? 0);
  }

  /** Gives up the question's meshes: the scene releases them and the view drops its arrays (§4.3). */
  private giveUpQuestion(): void {
    this.asking.meshes = [];
    this.asking.patches = [];
    this.asking.shown = false;
    this.asking.framed = '';
    this.scene.clear();
  }

  /** Whether an action at a meet question ends it: the final view of the last step confirmed, or a single-step kit without pairs confirmed at once. */
  private endsMeeting(question: AskedMeet, action: MeetAction): boolean {
    if (action.do !== 'confirm' && action.do !== 'fit') return false;
    if (
      question.about === 'parts' &&
      question.assembly &&
      question.assembly.step < question.assembly.totalSteps
    )
      return false;
    if (question.stage === 'fitted') return action.do === 'confirm';
    // A kit in place has no final view of its parts (§15 Q5): its pairs are the picture.
    const marked = question.marks !== null && question.pairs.some(({ on, of }) => on && of);
    return (
      question.about === 'parts' &&
      question.inPlace !== false &&
      !marked &&
      !question.assembly?.proposedFlat
    );
  }

  /** Answers the question on screen. False when none waits. */
  private answerQuestion(answer: Answer): boolean {
    const resolve = this.asking.answer;
    const question = this.question;
    if (!resolve || !question) return false;
    this.asking.answer = null;
    const restart = answer.kind === 'up' && (answer.swap || answer.baseFile !== undefined);
    if (answer.kind === 'up' && !restart && !answer.confirm)
      this.asking.options = answer.orientation;
    if (restart) {
      this.asking.swapped = true;
      this.asking.partsRotated = false;
    }
    const ends =
      answer.kind === 'up'
        ? answer.confirm
        : question.kind === 'meet' && this.endsMeeting(question, answer.action);
    if (ends || restart) {
      // After the last Confirm the conversion runs as it does without a question (PM decision).
      if (ends && this.lastQuestion(question)) this.giveUpQuestion();
      this.question = null;
      this.showTurn(null);
      this.showQuestion();
      this.emit();
    }
    resolve(answer);
    return true;
  }

  /** The rotation on screen at an up question: the one asked about, with a turn being tried out. */
  private rotationAtQuestion(): Rotation | null {
    const question = this.upQuestion();
    if (!question) return null;
    const { turn } = this.turned;
    return turn ? multiply(turn, question.orientation.rotation) : question.orientation.rotation;
  }

  confirmUp(options?: OrientationOptions): void {
    if (!this.upQuestion()) return;
    const orientation =
      options ??
      (this.turned.turn ? { rotation: this.rotationAtQuestion()! } : this.asking.options);
    this.answerQuestion({ kind: 'up', orientation, confirm: true });
  }

  /** An answer that brings the next question; resolves when it is on screen. */
  private answerAndWait(answer: Answer): Promise<void> {
    return new Promise((resolve) => {
      this.asking.waiters.push(resolve);
      if (!this.answerQuestion(answer)) {
        this.asking.waiters.pop();
        resolve();
      }
    });
  }

  answerUp(options: OrientationOptions = {}): Promise<void> {
    return this.answerAndWait({
      kind: 'up',
      orientation: options,
      confirm: false,
    });
  }

  swapAtQuestion(): Promise<void> {
    return this.answerAndWait({
      kind: 'up',
      orientation: {},
      confirm: false,
      swap: true,
    });
  }

  chooseBase(file: number | null): Promise<void> {
    return this.answerAndWait({
      kind: 'up',
      orientation: {},
      confirm: false,
      baseFile: file,
    });
  }

  /**
   * Picks a source preset, or none, at an up question (#100 design note §5): the question comes
   * again, the file standing the preset's way.
   */
  setPreset(id: string | null): Promise<void> {
    const preset = id === null ? null : findSourcePreset(id);
    if (id !== null && !preset) throw new Error(`No source preset "${id}"`);
    const question = this.upQuestion();
    if (!question) return Promise.resolve();
    // At a pair's figure the base is asked again under the preset: both start from it.
    if (question.role === 'figure') this.asking.swapped = true;
    this.preset = id;
    return this.answerAndWait({
      kind: 'up',
      orientation: {},
      confirm: false,
      preset,
    });
  }

  /**
   * What the person did at a meet question (#93, patches §5.6): the worker applies it and the
   * question comes back. Resolves when it is on screen; at once for the answer that ends the
   * meeting, after which the conversion goes on.
   */
  private sendMeet(action: MeetAction): Promise<void> {
    const question = this.meetQuestion();
    if (!question) return Promise.resolve();
    const answer: Answer = { kind: 'meet', action };
    if (this.endsMeeting(question, action)) {
      this.answerQuestion(answer);
      return Promise.resolve();
    }
    return this.answerAndWait(answer);
  }

  answerMeet(action: MeetAction): Promise<void> {
    return this.sendMeet(action);
  }

  tap(
    file: number,
    point: Vec3,
    pair = this.meet.pair,
    { flat = false }: { flat?: boolean } = {},
  ): Promise<void> {
    return this.sendMeet({
      do: 'tap',
      at: { file, point },
      pair,
      ...(flat && { flat: true }),
    });
  }

  brush(
    file: number,
    points: Vec3[],
    {
      erase = false,
      pair = this.meet.pair,
      radiusMm = BRUSH_RADIUS_MM,
    }: { erase?: boolean; pair?: number; radiusMm?: number } = {},
  ): Promise<void> {
    return this.sendMeet({
      do: 'brush',
      at: points.map((point) => ({ file, point })),
      pair,
      radiusMm,
      ...(erase && { erase: true }),
    });
  }

  setFlatFace(on: boolean): void {
    this.setMeet({
      flat: on,
      ...(on && { brush: false, erase: false, orientGizmo: false }),
    });
    if (on) this.scene.setBrush(false);
    this.showQuestion();
    this.emit();
  }

  setBrushRadius(mm: number): void {
    const clamped = Math.max(
      BRUSH_MIN_MM,
      Math.min(this.brushMaxMm, Math.round(mm / BRUSH_STEP_MM) * BRUSH_STEP_MM),
    );
    this.setMeet({ brushRadiusMm: clamped });
    this.meetInputs.brushSize.value = String(clamped);
    this.meetInputs.brushSizeValue.textContent = `${clamped} mm`;
    this.emit();
  }

  clearMarks(pair?: number): Promise<void> {
    return this.sendMeet({ do: 'clear', ...(pair !== undefined && { pair }) });
  }

  undoMark(): Promise<void> {
    return this.sendMeet({ do: 'undo' });
  }

  fitMeeting(): Promise<void> {
    return this.sendMeet({ do: 'fit' });
  }

  backToMarks(): Promise<void> {
    return this.sendMeet({ do: 'back' });
  }

  confirmMeet(): Promise<void> {
    return this.sendMeet({ do: 'confirm' });
  }

  selectStartPart(file: number): Promise<void> {
    return this.sendMeet({ do: 'select-start', part: file });
  }

  selectNextPart(file: number): Promise<void> {
    return this.sendMeet({ do: 'select-part', part: file });
  }

  prevPart(): Promise<void> {
    return this.sendMeet({ do: 'prev-step' });
  }

  rotateAssembled(rotation: Rotation): Promise<void> {
    return this.sendMeet({ do: 'orient-assembled', rotation });
  }

  resetAssembledOrientation(): Promise<void> {
    return this.sendMeet({ do: 'orient-assembled', reset: true });
  }

  setOrientGizmo(on: boolean): void {
    if (this.meet.orientGizmo === on) return;
    this.setMeet({
      orientGizmo: on,
      ...(on && { brush: false, erase: false }),
    });
    if (on) this.scene.setBrush(false);
    this.showQuestion();
    this.emit();
  }

  liftMeeting(mm: number): Promise<void> {
    return this.nudge({ liftMm: mm });
  }

  turnMeeting(deg: number): Promise<void> {
    return this.nudge({ turnDeg: deg });
  }

  moveMeeting(delta: Vec3): Promise<void> {
    return this.nudge({ moveMm: delta });
  }

  slideMeeting(axis: SlideAxis, mm: number): Promise<void> {
    const frame = this.meetQuestion()?.fitFrame;
    if (!frame || mm === 0) return Promise.resolve();
    const vec = axis === 'u' ? frame.u : frame.v;
    return this.nudge({ moveMm: [vec[0] * mm, vec[1] * mm, vec[2] * mm] });
  }

  rotateMeeting(rotation: Rotation): Promise<void> {
    return this.nudge({ rotate: rotation });
  }

  resetMeeting(): Promise<void> {
    return this.nudge({ reset: true });
  }

  setTilt(mode: 'keep' | 'free' | null): Promise<void> {
    return this.nudge({ turn: mode });
  }

  setGizmoMode(mode: GizmoMode): void {
    if (this.meet.gizmoMode === mode) return;
    this.setMeet({ gizmoMode: mode });
    this.showQuestion();
    this.emit();
  }

  setGizmoSpace(space: GizmoSpace): void {
    if (this.meet.gizmoSpace === space) return;
    this.setMeet({ gizmoSpace: space });
    this.showQuestion();
    this.emit();
  }

  setMoveStep(mm: number): void {
    if (!(MOVE_STEPS_MM as readonly number[]).includes(mm) || this.meet.moveStepMm === mm) return;
    this.setMeet({ moveStepMm: mm });
    this.showQuestion();
    this.emit();
  }

  setTurnStep(deg: number): void {
    if (!(TURN_STEPS_DEG as readonly number[]).includes(deg) || this.meet.turnStepDeg === deg)
      return;
    this.setMeet({ turnStepDeg: deg });
    this.showQuestion();
    this.emit();
  }

  /** A ray from the camera through a canvas point, as the worker reads it: in the layout on screen. */
  private targetAt(x: number, y: number): Target | null {
    const ray = this.scene.rayAt(x, y);
    if (!ray) return null;
    const question = this.meetQuestion();
    const apart =
      question?.stage === 'pairs' && this.showsApart(question) && question.apart !== null;
    return { ray, ...(apart && { apart: true }) };
  }

  /** A tap at canvas point (x, y) at the pairs stop: the surface around it, on the pair selected. */
  private tapAt(x: number, y: number): Promise<void> {
    const question = this.meetQuestion();
    const at = this.targetAt(x, y);
    if (!question || question.stage !== 'pairs' || !at) return Promise.resolve();
    return this.sendMeet({
      do: 'tap',
      at,
      pair: this.meet.pair,
      ...(this.meet.flat && { flat: true }),
    });
  }

  private flushBrush(): void {
    this.brushing.frame = 0;
    const question = this.meetQuestion();
    if (
      this.brushing.dabs.length === 0 ||
      !question ||
      question.stage !== 'pairs' ||
      !this.asking.answer
    )
      return;
    const at = this.brushing.dabs.splice(0);
    void this.sendMeet({
      do: 'brush',
      at,
      pair: this.meet.pair,
      radiusMm: this.meet.brushRadiusMm,
      ...(this.meet.erase && { erase: true }),
    });
  }

  private queueDab(x: number, y: number): void {
    const at = this.targetAt(x, y);
    if (!at) return;
    this.brushing.dabs.push(at);
    this.brushing.frame ||= requestAnimationFrame(() => this.flushBrush());
  }

  async pickAt(x: number, y: number): Promise<Hit | null> {
    const at = this.targetAt(x, y);
    if (!at) return null;
    await this.sendMeet({ do: 'pick', at });
    return this.meetQuestion()?.picked ?? null;
  }

  /**
   * Turns the camera about the spot under canvas point (x, y) at a meet question (#93): the worker
   * says what is there, the scene moves the orbit's centre to it. Resolves with what was hit.
   */
  async focusAt(x: number, y: number): Promise<Hit | null> {
    const at = this.targetAt(x, y);
    if (!at || !this.meetQuestion()) return null;
    await this.sendMeet({ do: 'pick', at });
    const hit = this.meetQuestion()?.picked ?? null;
    if (hit) this.scene.focusOn(hit.file, hit.point);
    return hit;
  }

  screenOf(file: number, point: Vec3): [number, number] | null {
    return this.scene.screenOf(file, point);
  }

  focusFile(file: number): void {
    this.scene.focusFile(file);
  }

  /** The Look at buttons of a meet question: each file shown (or one Assembled button when >1 joined), and all of them. */
  private showViewButtons(shown: readonly Shown[], assembly: AssemblyProgress | null = null): void {
    const assembled = assembly && assembly.assembled.length > 1 ? assembly.assembled : null;
    const buttons: HTMLButtonElement[] = [];
    if (assembled) {
      const assembledSet = new Set(assembled);
      const groupBtn = document.createElement('button');
      groupBtn.type = 'button';
      groupBtn.className = 'btn btn-sm';
      groupBtn.textContent = this.copy.assembled;
      groupBtn.addEventListener('click', () => this.scene.focusFiles(assembled));
      buttons.push(groupBtn);
      for (const { file } of shown) {
        if (assembledSet.has(file)) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm';
        button.textContent = partName(this.nameOf(file));
        button.addEventListener('click', () => this.scene.focusFile(file));
        buttons.push(button);
      }
    } else {
      for (const { file } of shown) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm';
        button.textContent = partName(this.nameOf(file));
        button.addEventListener('click', () => this.scene.focusFile(file));
        buttons.push(button);
      }
    }
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'btn btn-sm';
    all.textContent = this.copy.viewAll;
    all.addEventListener('click', () => this.scene.setCamera(34, 22, 1));
    this.meetInputs.view.replaceChildren(...buttons, all);
  }

  /** Raises, lowers, slides, moves/rotates freely, resets or lets tilt what is fitted at the final view. */
  private nudge(change: {
    liftMm?: number;
    turnDeg?: number;
    moveMm?: Vec3;
    rotate?: Rotation;
    reset?: boolean;
    turn?: 'keep' | 'free' | null;
  }): Promise<void> {
    if (!this.meetQuestion()) return Promise.resolve();
    return this.sendMeet({ do: 'nudge', ...change });
  }

  /** Shows a turn being tried out at an up question, on the meshes and in words; null drops it. */
  private showTurn(turn: Rotation | null): void {
    const deg = turn ? turnAngleDeg(turn) : 0;
    this.turned = { turn: deg > 0 ? turn : null, turnDeg: deg };
    this.scene.setTurn(this.turned.turn);
    const pending = this.copy.describeAskPending(this.turned.turn ? deg : 0);
    this.ask.pending.hidden = pending === null;
    this.ask.pending.textContent = pending ?? '';
  }

  turn(axis: TurnAxis, deg: number): void {
    if (!this.upQuestion()) return;
    this.showTurn(multiply(fromAxisAngle(TURN_AXES[axis], deg), this.turned.turn ?? IDENTITY));
    this.emit();
  }

  resetTurn(): void {
    this.showTurn(null);
    this.emit();
  }

  setCamera(azimuthDeg: number, elevationDeg: number, zoom: number): void {
    this.scene.setCamera(azimuthDeg, elevationDeg, zoom);
  }

  setWireframe(on: boolean): void {
    this.scene.setWireframe(on);
  }

  // The up question's controls (#92): each change is an answer the worker resolves and asks again
  // with; the turn buttons are a preview; Confirm converts.
  private wireAsk(): void {
    const ask = this.ask;
    ask.source.replaceChildren(
      new Option(this.copy.noPreset, ''),
      ...SOURCE_PRESETS.map((preset) => new Option(preset.label, preset.id)),
    );
    ask.source.addEventListener('change', () => void this.setPreset(ask.source.value || null));
    for (const button of ask.up.querySelectorAll<HTMLButtonElement>('[data-up]')) {
      // The axis the mini stands on, pressed again, changes nothing (a select's change never fired
      // for it); pressed while the mini is tilted off it or a turn is tried out, it stands it up.
      button.addEventListener('click', () => {
        const standing = this.upQuestion()?.orientation.tiltDeg === 0 && this.turned.turn === null;
        if (button.getAttribute('aria-pressed') === 'true' && standing) return;
        this.answerQuestion({
          kind: 'up',
          orientation: { up: button.dataset.up as UpAxis },
          confirm: false,
        });
      });
    }
    for (const button of ask.turn.querySelectorAll<HTMLButtonElement>('[data-turn]')) {
      button.addEventListener('click', () =>
        this.turn(button.dataset.turn as TurnAxis, Number(button.dataset.deg ?? TURN_STEP_DEG)),
      );
    }
    ask.turnByHand.addEventListener('change', () =>
      this.scene.setTurnGizmo(
        ask.turnByHand.checked
          ? (turned) => {
              this.showTurn(turned);
              this.emit();
            }
          : null,
      ),
    );
    ask.setDown.addEventListener('click', () => {
      const rotation = this.rotationAtQuestion();
      if (rotation)
        this.answerQuestion({
          kind: 'up',
          orientation: { rotation, setDown: true },
          confirm: false,
        });
    });
    ask.reset.addEventListener('click', () =>
      this.answerQuestion({ kind: 'up', orientation: {}, confirm: false }),
    );
    ask.swap.addEventListener('click', () =>
      this.answerQuestion({
        kind: 'up',
        orientation: {},
        confirm: false,
        swap: true,
      }),
    );
    ask.confirm.addEventListener('click', () => this.confirmUp());
    ask.base.addEventListener('change', () =>
      this.answerQuestion({
        kind: 'up',
        orientation: {},
        confirm: false,
        baseFile: ask.base.value === '' ? null : Number(ask.base.value),
      }),
    );
  }

  // Where the parts meet (#93, patches §7): the pairs stop's tools, the final view's buttons.
  private wireMeet(): void {
    const meet = this.meetInputs;
    meet.add.addEventListener('click', () => this.addPair());
    meet.flat.addEventListener('click', () => this.setFlatFace(!this.meet.flat));
    meet.brush.addEventListener('click', () => {
      const brush = !this.meet.brush;
      this.setMeet({
        brush,
        ...(brush && { flat: false, orientGizmo: false }),
        ...(!brush && { erase: false }),
      });
      this.scene.setBrush(this.meet.brush);
      this.showQuestion();
      this.emit();
    });
    meet.erase.addEventListener('click', () => {
      const erase = !this.meet.erase;
      // Erasing is a brush that takes away.
      this.setMeet({ erase, ...(erase && { brush: true, flat: false, orientGizmo: false }) });
      this.scene.setBrush(this.meet.brush);
      this.showQuestion();
      this.emit();
    });
    for (const button of meet.orient.querySelectorAll<HTMLButtonElement>('[data-orient-axis]')) {
      button.addEventListener('click', () => {
        const axis = ORIENT_AXES[button.dataset.orientAxis as keyof typeof ORIENT_AXES];
        const deg = Number(button.dataset.orientDeg);
        void this.rotateAssembled(fromAxisAngle(axis, deg));
      });
    }
    meet.orientReset.addEventListener('click', () => void this.resetAssembledOrientation());
    meet.orientByHand.addEventListener('change', () =>
      this.setOrientGizmo(meet.orientByHand.checked),
    );
    meet.brushSize.addEventListener('input', () =>
      this.setBrushRadius(Number(meet.brushSize.value)),
    );
    meet.undo.addEventListener('click', () => void this.sendMeet({ do: 'undo' }));
    meet.clear.addEventListener('click', () => void this.sendMeet({ do: 'clear' }));
    meet.start.addEventListener(
      'change',
      () => void this.selectStartPart(Number(meet.start.value)),
    );
    meet.next.addEventListener('change', () => void this.selectNextPart(Number(meet.next.value)));
    meet.prev.addEventListener('click', () => void this.prevPart());
    meet.apart.addEventListener('click', () => {
      this.setMeet({ apart: !this.meet.apart });
      this.showQuestion();
      this.emit();
    });
    for (const button of meet.gizmoMode.querySelectorAll<HTMLButtonElement>('[data-gizmo-mode]'))
      button.addEventListener('click', () =>
        this.setGizmoMode(button.dataset.gizmoMode as GizmoMode),
      );
    for (const button of meet.gizmoSpace.querySelectorAll<HTMLButtonElement>('[data-gizmo-space]'))
      button.addEventListener('click', () =>
        this.setGizmoSpace(button.dataset.gizmoSpace as GizmoSpace),
      );
    for (const button of meet.moveStep.querySelectorAll<HTMLButtonElement>('[data-move-step]'))
      button.addEventListener('click', () => this.setMoveStep(Number(button.dataset.moveStep)));
    for (const button of meet.turnStep.querySelectorAll<HTMLButtonElement>('[data-turn-step]'))
      button.addEventListener('click', () => this.setTurnStep(Number(button.dataset.turnStep)));
    for (const button of meet.adjust.querySelectorAll<HTMLButtonElement>('[data-meet-lift]'))
      button.addEventListener(
        'click',
        () =>
          void this.nudge({
            liftMm: Number(button.dataset.meetLift) * this.meet.moveStepMm,
          }),
      );
    for (const button of meet.adjust.querySelectorAll<HTMLButtonElement>('[data-meet-slide]'))
      button.addEventListener('click', () => {
        const [axis, sign] = button.dataset.meetSlide!.split(':');
        void this.slideMeeting(axis as SlideAxis, Number(sign) * this.meet.moveStepMm);
      });
    for (const button of meet.adjust.querySelectorAll<HTMLButtonElement>('[data-meet-turn]'))
      button.addEventListener(
        'click',
        () => void this.nudge({ turnDeg: Number(button.dataset.meetTurn) * this.meet.turnStepDeg }),
      );
    meet.tilt.addEventListener('click', () => {
      const question = this.meetQuestion();
      const fit = question && this.fitOf(question);
      if (fit) void this.nudge({ turn: fit.kept === 'free' ? 'keep' : 'free' });
    });
    meet.resetFit.addEventListener('click', () => void this.resetMeeting());
    meet.back.addEventListener('click', () => void this.sendMeet({ do: 'back' }));
    meet.confirm.addEventListener('click', () => void this.sendMeet({ do: 'confirm' }));
  }

  /**
   * Fingers and buttons on the view's canvas (#93): a tap within `TAP_MAX_PX` and `TAP_MAX_MS`
   * marks, a right-click or a finger held `FOCUS_HOLD_MS` turns the view about the spot, a drag
   * with the brush on paints, anything else orbits.
   */
  private wireCanvas(): void {
    const canvas = this.scene.canvas;
    const canvasPoint = (event: PointerEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [event.clientX - rect.left, event.clientY - rect.top];
    };
    const endPress = (): void => {
      if (this.press) clearTimeout(this.press.hold);
      this.press = null;
    };
    canvas.addEventListener('pointerdown', (event) => {
      this.pointers.add(event.pointerId);
      endPress();
      const stage = this.meetQuestion()?.stage;
      if (stage === 'pairs' && !this.meet.orientGizmo) {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic events or detached canvases may reject pointer capture.
        }
      }
      // A second finger orbits: the first one's drag is not a tap or a stroke any more.
      if (this.pointers.size !== 1 || (event.button !== 0 && event.button !== 2)) return;
      if (this.scene.draggingGizmo) return;
      const [x, y] = canvasPoint(event);
      const held: Press = {
        id: event.pointerId,
        button: event.button,
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
        last: null,
        focused: false,
        hold: 0,
      };
      // A finger held still on a part turns the view about it.
      if (event.pointerType === 'touch')
        held.hold = window.setTimeout(() => {
          // A finger held on the fit gizmo drags it (#205): its listener runs after this one.
          if (this.press !== held || held.last || this.scene.draggingGizmo) return;
          held.focused = true;
          void this.focusAt(x, y);
        }, FOCUS_HOLD_MS);
      this.press = held;
    });
    canvas.addEventListener('pointermove', (event) => {
      const press = this.press;
      if (!press || press.id !== event.pointerId) return;
      if (event.pointerType === 'mouse' && press.button === 0 && (event.buttons & 1) === 0) {
        this.pointers.delete(event.pointerId);
        endPress();
        return;
      }
      const far = Math.hypot(event.clientX - press.x, event.clientY - press.y) > TAP_MAX_PX;
      if (far) clearTimeout(press.hold);
      if (press.button !== 0 || !this.meet.brush || this.meetQuestion()?.stage !== 'pairs') return;
      if (!press.last && !far) return;
      const [x, y] = canvasPoint(event);
      if (press.last && Math.hypot(x - press.last[0], y - press.last[1]) < BRUSH_STEP_PX) return;
      press.last = [x, y];
      this.queueDab(x, y);
    });
    const release = (event: PointerEvent): void => {
      this.pointers.delete(event.pointerId);
      try {
        if (canvas.hasPointerCapture(event.pointerId))
          canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore if pointer capture was already released.
      }
      const down = this.press;
      if (!down || down.id !== event.pointerId) return;
      endPress();
      if (event.type !== 'pointerup' || down.last || down.focused || !this.meetQuestion()) return;
      const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (moved > TAP_MAX_PX || performance.now() - down.at > TAP_MAX_MS) return;
      // A right-click turns the view about the spot; a tap marks it (unless rotating via gizmo).
      if (down.button === 2) void this.focusAt(...canvasPoint(event));
      else if (!this.meet.orientGizmo) void this.tapAt(...canvasPoint(event));
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('lostpointercapture', (event) => {
      this.pointers.delete(event.pointerId);
      if (this.press?.id === event.pointerId) endPress();
    });
    window.addEventListener('blur', this.onWindowBlur);
  }

  dispose(): void {
    this.end();
    window.removeEventListener('blur', this.onWindowBlur);
    if (this.press) clearTimeout(this.press.hold);
    if (this.brushing.frame) cancelAnimationFrame(this.brushing.frame);
    this.scene.dispose();
    const [sceneHost, controls] = this.hosts as [HTMLElement, HTMLElement];
    controls.replaceChildren();
    this.ask.confirm.remove();
    this.meetInputs.confirm.remove();
    this.footer?.classList.remove('mt-questions');
    this.panel?.remove();
    sceneHost.classList.remove('mt-questions', 'mt-questions-scene');
    controls.classList.remove('mt-questions', 'mt-questions-controls');
    for (const host of this.hosts)
      for (let k = 1; k <= PAIR_COLOURS.length; k++) host.style.removeProperty(`--pair-${k}`);
    this.released();
  }
}
