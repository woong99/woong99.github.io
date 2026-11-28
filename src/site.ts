// 블로그 기본 정보. 배포 주소가 정해지면 url 을 바꾼다.
export const SITE = {
  title: 'potatowoong.log',
  description: '직접 재현하고, 측정하고, 비교해 본 백엔드 기록',
  author: '포테이토웅',
  url: 'https://woong99.github.io',
  locale: 'ko-KR',
  /** 검색엔진 소유 확인용 메타 태그 값 */
  verification: {
    google: 'bL-PsekV4Db7AJDCFlkDo3ClazTsVBRwGkzUG89k7bU',
    naver: '15e61a5c6fe6e8d4e761a3913f094b88a4d4cef2',
  },
} as const;
