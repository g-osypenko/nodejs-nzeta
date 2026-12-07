/**
 * Ready models offered with Ready Engine: the buyer picks one to be included in the purchase.
 * The id is the model's code: the server keeps it with the order and the license, and the key
 * starts with it (OW-…, RW-…, AL-…); the loader downloads that model after the key is entered.
 * Names and pictures are placeholders until the real models exist. The codes must match
 * READY_MODELS in src/shared/license-key.ts.
 */
export interface ReadyModel {
  id: string;
}

export const READY_MODELS: readonly ReadyModel[] = [{ id: 'OW' }, { id: 'RW' }, { id: 'AL' }];
