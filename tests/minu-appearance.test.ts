// @vitest-environment jsdom
import {it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
it('changes and resets all appearance modes',()=>{
 vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener:()=>{}}));
 window.eval(readFileSync('src/lib/minu-appearance.js','utf8'));
 const e=(window as any).minuAppearance;
 expect(e.modes.length).toBe(21);
 for(const theme of e.modes){e.save({...e.defaults,theme});if(theme!=='Original')expect(document.documentElement.style.getPropertyValue('--minu-bg')).toMatch(/^#/);}
 e.save(e.defaults);expect(document.documentElement.dataset.minuTheme).toBeUndefined();
 vi.unstubAllGlobals();
});
