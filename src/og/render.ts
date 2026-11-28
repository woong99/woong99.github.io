// 글 공유용 대표 이미지(Open Graph, 1200x630)를 빌드 시점에 PNG로 만든다.
// satori 가 HTML/CSS 비슷한 트리를 SVG 로 그리고, resvg 가 PNG 로 바꾼다.
import fs from 'node:fs/promises';
import path from 'node:path';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { SITE } from '../site';

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

const COLORS = {
  paper: '#ffffff',
  ink: '#1a1f1c',
  soft: '#6b736e',
  brand: '#1f7a5a',
};

// 빌드는 레포 루트에서 실행되므로 cwd 기준으로 읽는다 (번들 후에는 import.meta.url 위치가 바뀜)
const fontDir = path.join(process.cwd(), 'src/og/fonts');
let fontsPromise: Promise<{ bold: Buffer; regular: Buffer; icon: string }> | undefined;

function loadAssets() {
  fontsPromise ??= Promise.all([
    fs.readFile(path.join(fontDir, 'Pretendard-Bold.otf')),
    fs.readFile(path.join(fontDir, 'Pretendard-Regular.otf')),
    fs.readFile(path.join(process.cwd(), 'public/favicon.svg')),
  ]).then(([bold, regular, icon]) => ({
    bold,
    regular,
    icon: `data:image/svg+xml;base64,${icon.toString('base64')}`,
  }));
  return fontsPromise;
}

type Node = { type: string; props: { style?: Record<string, unknown>; children?: unknown; [key: string]: unknown } };
const h = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style, children, ...extra },
});

export interface OgInput {
  title: string;
  /** 제목 아래 보조 문구 (태그나 날짜 등) */
  footer?: string;
}

export async function renderOgImage({ title, footer }: OgInput): Promise<Buffer> {
  const { bold, regular, icon } = await loadAssets();
  // 긴 제목은 글자 크기를 줄인다
  const titleSize = title.length > 40 ? 58 : title.length > 24 ? 66 : 76;

  const PAD_X = 80;
  const BAR = 14;
  const tree = h(
    'div',
    {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      display: 'flex',
      flexDirection: 'column',
      background: COLORS.paper,
      fontFamily: 'Pretendard',
    },
    [
      h(
        'div',
        {
          width: OG_WIDTH,
          height: OG_HEIGHT - BAR,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: `64px ${PAD_X}px 56px`,
        },
        [
          h('div', { display: 'flex', alignItems: 'center' }, [
            h('img', { width: 60, height: 60, marginRight: 18 }, undefined, { src: icon, width: 60, height: 60 }),
            h('div', { fontSize: 34, fontWeight: 700, color: COLORS.brand }, SITE.title),
          ]),
          h(
            'div',
            {
              display: 'block',
              width: OG_WIDTH - PAD_X * 2,
              fontSize: titleSize,
              fontWeight: 700,
              lineHeight: 1.3,
              color: COLORS.ink,
              wordBreak: 'keep-all',
              lineClamp: 3,
            },
            title,
          ),
          h('div', { display: 'flex', fontSize: 30, fontWeight: 400, color: COLORS.soft, whiteSpace: 'pre' }, footer ?? SITE.description),
        ],
      ),
      h('div', { width: OG_WIDTH, height: BAR, background: COLORS.brand }),
    ],
  );

  const svg = await satori(tree as never, {
    width: OG_WIDTH,
    height: OG_HEIGHT,
    fonts: [
      { name: 'Pretendard', data: regular, weight: 400, style: 'normal' },
      { name: 'Pretendard', data: bold, weight: 700, style: 'normal' },
    ],
  });
  return new Resvg(svg, { fitTo: { mode: 'width', value: OG_WIDTH } }).render().asPng();
}
