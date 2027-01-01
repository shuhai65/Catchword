declare module 'wink-pos-tagger' {
  interface PosToken {
    value: string
    tag: string
    normal: string
    pos: string
    lemma?: string
  }
  interface Tagger {
    tagSentence(text: string): PosToken[]
  }
  export default function posTagger(): Tagger
}
