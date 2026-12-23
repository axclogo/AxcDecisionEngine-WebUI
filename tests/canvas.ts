/** jsdom has no canvas; Semi's animation dependency only needs a stub at import time. / jsdom 无画布，仅为 Semi 动画依赖提供导入期桩。 */
const context = new Proxy({ fillStyle: '', strokeStyle: '', globalAlpha: 1, measureText: () => ({ width: 0 }), getImageData: () => ({ data: new Uint8ClampedArray(4) }), createLinearGradient: () => ({ addColorStop() {} }) } as Record<string, unknown>, { get: (target, key) => typeof key === 'string' && key in target ? target[key] : () => {}, set: (target, key, value) => { if (typeof key === 'string') target[key] = value; return true; } });
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', { configurable: true, value: () => context });
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() {} }) as DOMRect;
export {};
