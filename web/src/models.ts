/**
 * Ready models included in Ready Engine: since 2026-12-10 an RE- key opens every one of them and the
 * loader downloads them all after the key is entered (keys issued before keep their OW-/RW-/AL-
 * prefix). Names and pictures are placeholders until the real models exist. The codes must match
 * READY_MODELS in src/shared/license-key.ts.
 */
export interface ReadyModel {
  id: string;
}

export const READY_MODELS: readonly ReadyModel[] = [{ id: 'OW' }, { id: 'RW' }, { id: 'AL' }];
