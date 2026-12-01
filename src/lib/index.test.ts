import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as dev from './dev';
import * as lib from './index';
import * as painting from './painting';
import * as paintingPanel from './painting-panel';
import * as questions from './questions';
import * as three from './three';

// The library's API as a list (issue #50). Adding or removing an export means changing a
// line here, so the API only grows in a visible diff. Types leave no key at run time; they
// are pinned by the page and the regression net, which import only through the entries.

describe('the library entries', () => {
  it('index.ts exports exactly the public API', () => {
    expect(Object.keys(lib).sort()).toEqual([
      'AIR_DIR_EDGE',
      'AIR_DIR_SOFTNESS',
      'AIR_FLOW_GAIN',
      'AIR_HARDNESS',
      'APART_MIN_GAP_MM',
      'APART_SHARE',
      'BAKED_LEVEL',
      'BAKE_STEPS',
      'CONVERTER_VERSION',
      'CREATURE_SIZES',
      'ConversionCancelled',
      'ConversionProblem',
      'Converter',
      'DAB_SPACING',
      'DEFAULT_BRUSH',
      'DEFAULT_LOOK',
      'DISC_HEIGHT_MAX_MM',
      'DRY_OPACITY',
      'DRY_REFERENCE_MIN',
      'DRY_SOFTNESS',
      'DRY_THRESHOLD',
      'FILL_ANGLE_DEG',
      'FILL_CREASE_CAVITY',
      'FILL_TOOL_IDS',
      'FLAT_CAVITY',
      'GRID_SQUARE_MM',
      'GROUP_TOOL_IDS',
      'IDENTITY',
      'INK_FLAT',
      'LOD_SPECS',
      'LOOK_PRESETS',
      'MASK_TOOL_IDS',
      'MAX_GROUPS',
      'MAX_PAIRS',
      'MAX_PARTS',
      'MAX_STROKES',
      'PAINT_ENGINE_VERSION',
      'PAINT_FILE_EXTENSION',
      'PAINT_FILE_FORMAT',
      'PAINT_FILE_GZIP_ABOVE',
      'PAINT_FILE_MAX_BYTES',
      'PAINT_FILE_TYPE',
      'PAINT_FILE_VERSION',
      'PAINT_REACH_MM',
      'PAINT_SIZE',
      'PAINT_SOURCE_MESSAGES',
      'PROBLEM_MESSAGES',
      'RECENT_COLOURS_MAX',
      'REGION_REACH_MM',
      'SEED_ON_TRIANGLE_MM',
      'SHELL_MIN_TRIANGLES',
      'SIZES',
      'SNIFF_BYTES',
      'SOURCE_PRESETS',
      'SOURCE_ROLES',
      'STEPS',
      'TOOL_IDS',
      'TOP_CONE_DEG',
      'TOP_SHARE',
      'UNIT_FACTORS',
      'UP_AXES',
      'WASH_FLAT',
      'WASH_LIFT',
      'WASH_OCCLUSION',
      'checkFits',
      'compressPaint',
      'convertOptionsOf',
      'cutPlaneBasis',
      'encodeGlb',
      'engineOf',
      'estimateConversionBytes',
      'fillRegion',
      'findSourcePreset',
      'fingerprintOf',
      'fingerprintSources',
      'footprintMm',
      'fromAxisAngle',
      'glbEncoderReady',
      'groupsApart',
      'groupsOf',
      'isFillTool',
      'isGroupTool',
      'isMaskTool',
      'matchFingerprints',
      'matchSources',
      'memoryBudgetBytes',
      'multiply',
      'paintAtVertices',
      'paintFileOf',
      'paintedOnOlderEngine',
      'paintedTexture',
      'presetOf',
      'readKtx2Header',
      'readPaintFile',
      'readStlFile',
      'readStlFiles',
      'recentColours',
      'regionsOf',
      'sizeLabel',
      'sniffStl',
      'sourceRoles',
      'spaceDabs',
      'spreadPaintColour',
      'stepsOnSurface',
      'toProblem',
      'toolMask',
      'turnAngleDeg',
      'vertexColours',
      'writePaintFile',
    ]);
  });

  it('dev.ts exports exactly what tests and tooling use', () => {
    expect(Object.keys(dev).sort()).toEqual([
      'DETAIL_EFFORT',
      'DETAIL_EFFORTS',
      'addRoundBase',
      'computeVertexNormals',
      'detectUpAxis',
      'encodeAsciiStl',
      'encodeBinaryStl',
      'generateBumpySheet',
      'meshBuffers',
      'paintWhere',
      'placePairOnly',
      'pushOutward',
      'runPipeline',
      'weldVertices',
    ]);
  });

  it('three.ts exports exactly the helpers for drawing a baked mini', () => {
    expect(Object.keys(three).sort()).toEqual([
      'MINI_METALNESS',
      'MINI_ROUGHNESS',
      'SCENE_COLOURS_FALLBACK',
      'THUMBNAIL_AZIMUTH_DEG',
      'THUMBNAIL_ELEVATION_DEG',
      'THUMBNAIL_FOV_DEG',
      'THUMBNAIL_MARGIN',
      'THUMBNAIL_SIZE',
      'addTableLights',
      'bakedTextureBytes',
      'compressedTextureBytes',
      'createBakedGeometry',
      'createBakedMaterial',
      'createDetailTexture',
      'createLookUniforms',
      'disposeBakedMaterial',
      'ownCopy',
      'placeCameraOnSphere',
      'readSceneColours',
      'renderThumbnail',
      'transcodeDetail',
      'transcodePaint',
      'updateLookUniforms',
    ]);
  });

  it('questions.ts exports exactly the question view and its words (#119)', () => {
    expect(Object.keys(questions).sort()).toEqual([
      'BRUSH_RADIUS_MM',
      'BRUSH_STEP_PX',
      'FOCUS_HOLD_MS',
      'LIFT_STEP_MM',
      'MOVE_STEPS_MM',
      'PAIR_COLOURS',
      'PANEL_WIDTH_PX',
      'QUESTION_COPY',
      'TAP_MAX_MS',
      'TAP_MAX_PX',
      'TURN_STEPS_DEG',
      'TURN_STEP_DEG',
      'UPLOAD_BYTES_PER_FRAME',
      'describeAskPending',
      'describeAskedFile',
      'describeAssemblyStep',
      'describePairWarning',
      'describePairs',
      'describePart',
      'describeParts',
      'describePlacement',
      'describeUp',
      'mountQuestions',
      'partName',
    ]);
  });

  it('painting.ts exports exactly the painting view and its words (#127, #135, #139, #197)', () => {
    expect(Object.keys(painting).sort()).toEqual([
      'BRUSH_DEPTH_MM',
      'BRUSH_DEPTH_SOFT_MM',
      'BRUSH_MAX_MM',
      'BRUSH_MIN_MM',
      'CURSOR_MIN_PX',
      'DABS_PER_PASS',
      'DEPTH_BIAS_MM',
      'FACING_MIN_COS',
      'FRAME_BUDGET_MS',
      'GROUP_COLOURS',
      'GROUP_COVER',
      'GROUP_TINT_SHOWN',
      'GROUP_TINT_STRENGTH',
      'KEYFRAME_EVERY',
      'MASK_CUT',
      'MASK_SHOWN',
      'MASK_TINT',
      'MASK_TINT_STRENGTH',
      'PAINT_COPY',
      'PAINT_DILATION_RINGS',
      'PICK_MODE',
      'REPLAY_SLICE_MS',
      'REPLAY_SLICE_STEPS',
      'UNDO_STEPS',
      'describeGroup',
      'mountPainting',
    ]);
  });

  it('painting-panel.ts exports exactly the painter’s panel and its tables (#166)', () => {
    expect(Object.keys(paintingPanel).sort()).toEqual([
      'DIRECTIONS',
      'SIZE_STEP_MM',
      'SLIDERS',
      'UNIT_STEP',
      'mountPaintingPanel',
      'panelSwatches',
      'sliderValue',
    ]);
  });

  it('package.json points at every entry and stylesheet', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    expect(manifest.exports).toEqual({
      '.': './src/lib/index.ts',
      './three': './src/lib/three.ts',
      './dev': './src/lib/dev.ts',
      './questions': './src/lib/questions.ts',
      './questions.css': './src/lib/questions.css',
      './painting': './src/lib/painting.ts',
      './painting.css': './src/lib/painting.css',
      './painting-panel': './src/lib/painting-panel.ts',
      './painting-panel.css': './src/lib/painting-panel.css',
    });
  });

  it('index.ts and everything it re-exports stay free of three.js', () => {
    // A consumer without three.js (a Node script, a server writing GLBs) must be able to
    // load index.ts; three.js is only behind three.ts. Reading the sources is enough: what
    // index.ts re-exports imports nothing outside these files but npm packages.
    const importsThree = /from '(three|three\/[^']*)'|\/three\//;
    const url = new URL('.', import.meta.url);
    const sources = ['index.ts', 'read-file.ts'];
    for (const folder of ['pipeline', 'worker']) {
      for (const file of readdirSync(new URL(`${folder}/`, url))) sources.push(`${folder}/${file}`);
    }
    for (const file of sources) {
      expect(readFileSync(new URL(file, url), 'utf8'), file).not.toMatch(importsThree);
    }
  });
});
