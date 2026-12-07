<script lang="ts">
  import Dialog from '../Dialog.svelte';
  import Icon from '../Icon.svelte';
  import { version } from '#lib/version.ts';
  import { addToast } from '#lib/stores/app.ts';

  let { onclose }: { onclose: () => void } = $props();
  let feedback = $state('');

  const highlights = [
    { title: 'AutoClip local highlights', detail: 'Transcribe speech with Whisper Tiny in your browser, or import SRT/WebVTT captions, then review highlight suggestions before adding clips to the timeline.' },
    { title: 'Private model preparation', detail: 'The local Whisper model is downloaded from the dedicated model host and cached in this browser for later use.' },
    { title: 'Professional multitrack editing', detail: 'Keep working with the timeline, audio mixer, effects, transitions, and export tools in one editing workspace.' }
  ];

  async function copyFeedback() {
    const content = feedback.trim();
    if (!content) {
      addToast('Write a little feedback before copying it.', 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(`Minu Studio ${version} feedback\n\n${content}`);
      addToast('Feedback copied. It has not been sent.', 'success');
    } catch {
      addToast('Clipboard access is unavailable in this browser. Select and copy your feedback manually.', 'warning', 5000);
    }
  }
</script>

<Dialog title="What’s new in Minu Studio" description={`Release ${version} · Product updates and feedback`} width={540} {onclose}>
  <div class="release">
    <div class="release-list">
      {#each highlights as item, index}
        <article>
          <span class="number">0{index + 1}</span>
          <div><h3>{item.title}</h3><p>{item.detail}</p></div>
        </article>
      {/each}
    </div>
    <div class="feedback">
      <div class="feedback-heading"><Icon name="info" size={15} /><h3>Send product feedback</h3></div>
      <p>Tell us what worked, what felt confusing, or what you need next. Copy your note and share it with the Minu Studio team through your usual support channel.</p>
      <textarea bind:value={feedback} rows="4" maxlength="3000" placeholder="Your feedback (up to 3,000 characters)" aria-label="Product feedback"></textarea>
      <div class="feedback-footer"><span>{feedback.length}/3000 · copied locally only</span><button class="copy" onclick={copyFeedback}><Icon name="copy" size={13} /> Copy feedback</button></div>
    </div>
    <p class="privacy-note"><Icon name="lock" size={12} /> Feedback is not submitted automatically and stays in this form until you close it.</p>
  </div>
  {#snippet footer()}
    <button class="close" onclick={onclose}>Close</button>
  {/snippet}
</Dialog>

<style>
  .release { display: flex; flex-direction: column; gap: 18px; }
  .release-list { display: flex; flex-direction: column; gap: 14px; }
  article { display: flex; gap: 12px; }
  .number { color: var(--accent); font: 11px var(--font-editor); padding-top: 2px; }
  h3 { color: var(--text-primary); font-size: 12.5px; font-weight: 600; margin-bottom: 4px; }
  article p, .feedback > p { color: var(--text-secondary); font-size: 11.5px; line-height: 1.55; }
  .feedback { border: 1px solid var(--border); background: var(--bg-elevated); padding: 12px; display: flex; flex-direction: column; gap: 8px; }
  .feedback-heading { display: flex; align-items: center; gap: 7px; color: var(--accent); }
  .feedback-heading h3 { margin: 0; }
  textarea { width: 100%; resize: vertical; min-height: 86px; padding: 8px; color: var(--text-primary); background: var(--bg-deep); border: 1px solid var(--border); font: 12px/1.5 var(--font-ui); }
  textarea:focus { outline: 1px solid var(--accent); }
  .feedback-footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; color: var(--text-muted); font: 10px var(--font-editor); }
  button { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; font-size: 11.5px; border: 1px solid var(--border); }
  button.copy { color: #111; background: var(--accent); border-color: var(--accent); }
  button.close { color: var(--text-secondary); background: var(--bg-elevated); }
  .privacy-note { display: flex; gap: 6px; align-items: center; color: var(--text-muted); font-size: 10.5px; }
  .privacy-note :global(svg) { flex-shrink: 0; }
</style>
