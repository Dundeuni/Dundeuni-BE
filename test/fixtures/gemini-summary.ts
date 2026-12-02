export function withSummaryGuidance(modelExplanation: string): string {
  return [
    modelExplanation,
    '이 결과에는 모델이 판단할 수 있는 범위에 한계가 있습니다.',
    '사진을 처음 올린 곳을 찾아보세요.',
    '가능하다면 원본 사진과 비교해 보세요.',
    '돈이나 개인정보를 요청받았다면 공식 연락처로 확인하세요.',
  ].join(' ');
}
