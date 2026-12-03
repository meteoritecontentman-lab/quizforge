declare module 'stegcloak' {
  export default class StegCloak {
    constructor(encrypt?: boolean, integrity?: boolean);
    hide(message: string, password: string, cover?: string): string;
    reveal(encoded: string, password: string): string;
    static readonly zwc: string[];
  }
}
