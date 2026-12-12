// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const script=readFileSync('public/minu-appearance.js','utf8');
describe('appearance preferences',()=>{
  it('supports all themes and presets, persists and resets without touching project storage',()=>{
    localStorage.clear();
    localStorage.setItem('project-test','keep');
    vi.stubGlobal('matchMedia',()=>({matches:false,addEventListener:()=>{}}));
    document.body.innerHTML = '<div data-minu-appearance-settings></div>';
    window.eval(script);
    document.dispatchEvent(new Event('DOMContentLoaded'));
    const shadow=document.querySelector('#minu-appearance-control')!.shadowRoot!;
    const theme=shadow.querySelector<HTMLSelectElement>('#theme')!;
    const workspace=shadow.querySelector<HTMLSelectElement>('#workspace')!;
    expect(theme.options.length).toBe(21);
    expect(workspace.options.length).toBe(6);
    expect(document.documentElement.dataset.minuTheme).toBeUndefined();
    const change=(el:HTMLSelectElement,value:string)=>{el.value=value;el.dispatchEvent(new Event('input'));};
    for(const option of Array.from(theme.options)){
      change(theme,option.value);
      if(option.value!=='Original')expect(document.documentElement.style.getPropertyValue('--minu-bg')).toMatch(/^#/);
    }
    const listener=vi.fn();
    window.addEventListener('minu:workspace',listener);
    for(const option of Array.from(workspace.options))change(workspace,option.value);
    expect(listener).toHaveBeenCalledTimes(5);
    expect(JSON.parse(localStorage.getItem('minu.appearance.v1')!).workspace).toBe('Broadcast Studio');
    shadow.querySelector<HTMLButtonElement>('#reset')!.click();
    expect(document.documentElement.dataset.minuTheme).toBeUndefined();
    expect(document.documentElement.dataset.minuWorkspace).toBe('Original');
    expect(document.documentElement.style.getPropertyValue('--minu-bg')).toBe('');
    expect(localStorage.getItem('project-test')).toBe('keep');
    window.removeEventListener('minu:workspace',listener);
    vi.unstubAllGlobals();
  });
});
