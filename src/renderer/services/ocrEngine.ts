import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { OcrSettings } from '@shared/models/profile';
import type { OcrResult } from '@shared/models/subtitle';
import type { SubtitleTextNormalizer } from '@shared/utils/SubtitleTextNormalizer';
import { imageDataToDataUrl, preprocessImage } from './imagePreprocessing';

function tesseractAssetUrl(assetPath: string): string {
  return new URL(`./tesseract/${assetPath}`, window.location.href).href;
}

export class OcrEngine {
  private worker: Worker | undefined;
  private initializing: Promise<Worker> | undefined;

  constructor(
    private readonly settings: OcrSettings,
    private readonly normalizer: SubtitleTextNormalizer
  ) {}

  async recognize(image: ImageData, capturedAt = Date.now()): Promise<OcrResult> {
    const worker = await this.ensureWorker();
    const preprocessed = preprocessImage(image, this.settings.preset);
    const recognized = await worker.recognize(preprocessed);
    const rawText = recognized.data.text.trim();
    const normalizedText = await this.normalizer.normalize(rawText);

    return {
      rawText,
      normalizedText,
      confidence: Math.max(0, Math.min(1, recognized.data.confidence / 100)),
      capturedAt,
      debugImageDataUrl: this.settings.debugImage ? imageDataToDataUrl(image) : undefined
    };
  }

  async terminate(): Promise<void> {
    await this.worker?.terminate();
    this.worker = undefined;
    this.initializing = undefined;
  }

  private async ensureWorker(): Promise<Worker> {
    if (this.worker) {
      return this.worker;
    }

    this.initializing ??= createWorker('deu', undefined, {
      workerPath: tesseractAssetUrl('worker.min.js'),
      corePath: tesseractAssetUrl('core'),
      langPath: tesseractAssetUrl('lang'),
      cachePath: 'anivox-tessdata-v1',
      gzip: true,
      logger: () => undefined
    }).then(async (worker) => {
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
        user_defined_dpi: '240'
      });
      this.worker = worker;
      return worker;
    });

    return this.initializing;
  }
}
