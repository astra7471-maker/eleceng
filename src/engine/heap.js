// Dijkstra 용 이진 최소 힙 (키: 실수, 값: 정수)

export class MinHeap {
  constructor(cap = 256) {
    this.k = new Float64Array(cap);
    this.v = new Int32Array(cap);
    this.n = 0;
    this.topKey = 0;
  }

  push(key, val) {
    if (this.n === this.k.length) {
      const k2 = new Float64Array(this.n * 2);
      const v2 = new Int32Array(this.n * 2);
      k2.set(this.k);
      v2.set(this.v);
      this.k = k2;
      this.v = v2;
    }
    const k = this.k;
    const v = this.v;
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }

  /** 최소 원소의 값을 꺼낸다. 키는 this.topKey 에 남는다. */
  pop() {
    const k = this.k;
    const v = this.v;
    const top = v[0];
    this.topKey = k[0];
    const n = --this.n;
    if (n > 0) {
      const key = k[n];
      const val = v[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }
}
