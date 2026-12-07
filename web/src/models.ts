/**
 * Ready models offered with Ready Engine: the buyer picks one to be included in the purchase.
 * Placeholders until the real models exist; the choice is not sent to the server yet
 * (docs/product/web.md, "Крок перед оплатою").
 */
export interface ReadyModel {
  id: string;
}

export const READY_MODELS: readonly ReadyModel[] = [
  { id: 'model-1' },
  { id: 'model-2' },
  { id: 'model-3' },
];
