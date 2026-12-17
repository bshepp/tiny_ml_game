// @vitest-environment node
//
// Runs against the real TensorFlow.js, unlike the rest of the suite. The mock
// accepts any call in any order, so it can't catch a network that fails to
// build or a loaded model that refuses to train.

import * as tf from '@tensorflow/tfjs';
import { MODEL_ARCHITECTURES, createModel, loadTrainableModel } from './models';
import { SEQUENCE_FEATURES } from './gameLogic';

// vite.config.js aliases the import to the mock; Node's own resolver skips that.
vi.mock('@tensorflow/tfjs', async () => {
  const { createRequire } = await import('node:module');
  const real = createRequire(import.meta.url)('@tensorflow/tfjs');
  return { ...real, default: real };
});

const fitOnce = async (model) => {
  const xs = tf.randomUniform([10, SEQUENCE_FEATURES]);
  const ys = tf.oneHot(tf.tensor1d([0, 1, 2, 0, 1, 2, 0, 1, 2, 0], 'int32'), 3);
  try {
    return await model.fit(xs, ys, { epochs: 1, validationSplit: 0.2, verbose: 0 });
  } finally {
    xs.dispose();
    ys.dispose();
  }
};

const saveToMemory = async (model) => {
  let artifacts;
  await model.save(tf.io.withSaveHandler(async (a) => {
    artifacts = a;
    return { modelArtifactsInfo: { dateSaved: new Date(), modelTopologyType: 'JSON' } };
  }));
  return tf.io.fromMemory(artifacts);
};

describe.each(MODEL_ARCHITECTURES)('%s network on real TensorFlow.js', (arch) => {
  test('builds, predicts a probability distribution, and trains', async () => {
    const model = createModel(arch);

    const probs = await model.predict(tf.zeros([1, SEQUENCE_FEATURES])).data();
    expect(probs).toHaveLength(3);
    expect(probs.reduce((sum, p) => sum + p, 0)).toBeCloseTo(1, 4);

    const { history } = await fitOnce(model);
    expect(history.loss[0]).toEqual(expect.any(Number));
  });

  test('keeps its weights and can still train after a save and reload', async () => {
    const original = createModel(arch);
    await fitOnce(original);
    const input = tf.randomUniform([1, SEQUENCE_FEATURES]);
    const before = await original.predict(input).data();

    const reloaded = await loadTrainableModel(await saveToMemory(original));

    const after = await reloaded.predict(input).data();
    before.forEach((p, i) => expect(after[i]).toBeCloseTo(p, 5));
    await expect(fitOnce(reloaded)).resolves.toBeDefined();
  });
});
