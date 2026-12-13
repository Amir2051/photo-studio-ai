import { describe, expect, it } from 'vitest';
import { classifyMediaFile } from '../src/lib/mediaImport';

describe('video and audio file import classification', () => {
  it.each([
    ['camera.mp4', 'video/mp4', 'video'],
    ['camera.MOV', '', 'video'],
    ['camera.mxf', 'application/octet-stream', 'video'],
    ['screen-recording.webm', '', 'video'],
    ['interview.wav', 'audio/wav', 'audio'],
    ['voice.MP3', '', 'audio'],
    ['music.flac', 'application/octet-stream', 'audio'],
    ['podcast.m4a', '', 'audio'],
  ] as const)('classifies %s', (name, type, expected) => {
    expect(classifyMediaFile({ name, type })).toBe(expected);
  });

  it.each(['cover.png', 'document.pdf', 'project.json', 'archive.zip']) (
    'rejects unsupported file %s',
    (name) => {
      expect(classifyMediaFile({ name, type: '' })).toBeNull();
    },
  );
});
