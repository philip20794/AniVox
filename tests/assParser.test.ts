import { describe, expect, it } from 'vitest';
import { cleanAssDialogueText, hasExplicitAssSpeakerName, parseAss, parseAssTimecode } from '../src/shared/subtitles/assParser';

describe('ASS parser', () => {
  it('parses ASS timecodes to milliseconds', () => {
    expect(parseAssTimecode('0:00:00.00')).toBe(0);
    expect(parseAssTimecode('0:01:02.34')).toBe(62_340);
    expect(parseAssTimecode('1:02:03.45')).toBe(3_723_450);
  });

  it('removes ASS override tags before TTS', () => {
    expect(cleanAssDialogueText('{\\fad(120,80)}Hallo {\\c&H00FF00&}Welt!')).toBe('Hallo Welt!');
    expect(cleanAssDialogueText('{\\pos(120,80)}Nur Text')).toBe('Nur Text');
  });

  it('turns ASS line breaks into speakable spacing', () => {
    expect(cleanAssDialogueText('Erste Zeile\\NZweite Zeile')).toBe('Erste Zeile Zweite Zeile');
    expect(cleanAssDialogueText('Erste Zeile\\nZweite Zeile')).toBe('Erste Zeile Zweite Zeile');
  });

  it('distinguishes dialogue speaker names from named sign and opening events', () => {
    expect(hasExplicitAssSpeakerName({ style: 'Default', name: 'Nami', text: 'Los geht es.' })).toBe(true);
    expect(hasExplicitAssSpeakerName({ style: 'OP_Schild', name: 'Credits', text: 'Opening' })).toBe(false);
    expect(hasExplicitAssSpeakerName({ style: 'Namen_G', name: 'Monkey D. Luffy', text: 'Steckbrief' })).toBe(false);
  });

  it('parses event format fields and keeps commas in dialogue text', () => {
    const cues = parseAss(`
[Script Info]
Title: Sample

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.20,0:00:03.40,Default,Aki,0,0,0,,{\\i1}Hallo, komm mit!{\\i0}
Dialogue: 0,0:00:04.00,0:00:06.00,OP_Schild,,0,0,0,,Nicht sprechen
`);

    expect(cues).toEqual([
      {
        startMs: 1200,
        endMs: 3400,
        style: 'Default',
        name: 'Aki',
        text: '{\\i1}Hallo, komm mit!{\\i0}'
      },
      {
        startMs: 4000,
        endMs: 6000,
        style: 'OP_Schild',
        text: 'Nicht sprechen'
      }
    ]);
  });
});
