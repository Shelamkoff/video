export interface NextItemCountdownContext {
  readonly sourceRevision:number;
  readonly signal:AbortSignal;
  readonly next:Readonly<{id:string;title:string}>;
}
export interface NextItemCountdownState {
  readonly phase:'idle'|'waiting'|'disposed';
  readonly sourceRevision:number|null;
  readonly next:Readonly<{id:string;title:string}>|null;
  readonly remainingSeconds:number;
}
export interface NextItemCountdownOptions {
  /** Milliseconds, default 5000. Zero permits immediate continuation. */
  readonly delayMs?:number;
  /** Monotonic milliseconds, defaults to performance.now(). */
  readonly now?:()=>number;
  readonly onError?:(error:unknown)=>void|Promise<void>;
}
export interface NextItemCountdown {
  getState():NextItemCountdownState;
  subscribe(listener:(state:NextItemCountdownState)=>void|Promise<void>):()=>void;
  wait(context:NextItemCountdownContext):Promise<boolean>;
  cancel():boolean;
  advance():boolean;
  destroy():void;
}
export function createNextItemCountdown(options?:NextItemCountdownOptions):NextItemCountdown;
