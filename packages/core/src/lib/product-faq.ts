export interface ProductQuestion { question: string; answer: string }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#x27': "'", nbsp: ' ' };

const text = (html: string) => html
  .replace(/<[^>]*>/g, ' ')
  .replace(/&(amp|lt|gt|quot|#39|#x27|nbsp);/g, (_, name: string) => ENTITIES[name]!)
  .replace(/\s+/g, ' ')
  .trim();

/**
 * Ürün metninin sonundaki soru-yanıt bölümünü okur: son `<h2>` altındaki, soru işaretiyle biten `<h3>` başlıkları.
 * Sayfada görünenle yapısal veri böylece hep aynıdır; bölüm yoksa boş döner.
 */
export function productQuestions(description: string | null | undefined): ProductQuestion[] {
  const section = (description ?? '').split(/<h2\b[^>]*>/i).slice(1).at(-1) ?? '';
  return [...section.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>([\s\S]*?)(?=<h3\b|$)/gi)]
    .map(([, question, answer]) => ({ question: text(question!), answer: text(answer!) }))
    .filter(({ question, answer }) => question.endsWith('?') && answer !== '');
}

/** Google'ın beklediği FAQPage nesnesi; soru yoksa `null`. */
export function productFaqSchema(description: string | null | undefined): Record<string, unknown> | null {
  const questions = productQuestions(description);
  return questions.length === 0 ? null : {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: questions.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } })),
  };
}
