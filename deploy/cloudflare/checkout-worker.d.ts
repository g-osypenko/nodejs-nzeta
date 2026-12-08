/** Types of checkout-worker.js (plain JS: Cloudflare runs it as is, no build step). */
export interface CheckoutWorkerEnv {
  /** Host of the dedicated PayGate endpoint, e.g. api-name-0123….paygate.to (a Worker secret). */
  PAYGATE_ENDPOINT: string;
}

declare const worker: {
  fetch(request: Request, env: CheckoutWorkerEnv): Promise<Response>;
};
export default worker;
