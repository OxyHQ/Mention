import { describe, expect, it } from 'bun:test';
import { buildShareImageArgs } from '../../../services/webshell/shareImage';

describe('the share image', () => {
  it('runs ffmpeg on local files only, with the logo when there is one', () => {
    const args = buildShareImageArgs('/tmp/x/artwork.bin', '/tmp/x/logo.bin');
    // Every input is a local file ffmpeg may open by the file protocol alone.
    const inputs = args.flatMap((arg, i) => (arg === '-i' ? [args[i + 1]] : []));
    expect(inputs).toEqual(['/tmp/x/artwork.bin', '/tmp/x/logo.bin']);
    expect(args.filter((arg) => arg === '-protocol_whitelist')).toHaveLength(2);
    expect(args.filter((_arg, i) => args[i - 1] === '-protocol_whitelist')).toEqual([
      'file',
      'file',
    ]);
    expect(args.join(' ')).not.toMatch(/https?:|drawtext/);
    // One JPEG frame to stdout.
    expect(args.slice(-3)).toEqual(['-f', 'image2', '-']);
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('[1:v]scale=480:180');

    const plain = buildShareImageArgs('/tmp/x/artwork.bin');
    expect(plain.filter((arg) => arg === '-i')).toHaveLength(1);
    expect(plain[plain.indexOf('-filter_complex') + 1]).not.toContain('[1:v]');
  });
});
