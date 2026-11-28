// 블로그 기본 정보. 배포 주소가 정해지면 url 을 바꾼다.
export const SITE = {
  title: 'potatowoong.log',
  /** 한글 사이트 이름. 홈 제목과 검색엔진용 대체 이름에 쓴다 */
  name: '포테이토웅의 개발 블로그',
  description: '직접 재현하고, 측정하고, 비교해 본 백엔드 기록',
  author: '포테이토웅',
  url: 'https://woong99.github.io',
  locale: 'ko-KR',
  /** 검색엔진 소유 확인용 메타 태그 값 */
  verification: {
    google: 'bL-PsekV4Db7AJDCFlkDo3ClazTsVBRwGkzUG89k7bU',
    naver: '15e61a5c6fe6e8d4e761a3913f094b88a4d4cef2',
  },
  /** GoatCounter 계정 코드 (https://<code>.goatcounter.com). 비어 있으면 통계를 보내지 않는다 */
  goatcounter: 'potatowoong',
} as const;
