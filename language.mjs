const sampleLimit = 4096;

export function detectLanguage(source) {
  const sample = source.slice(0, sampleLimit);
  if (!sample.trim() || sample.includes('\0')) return;

  const shell = Number(/^\s*(?:if|elif)\b[^\n]*;\s*then\s*$/m.test(sample) && /^\s*fi\s*(?:#.*)?$/m.test(sample)) * 4
    + Number(/^\s*(?:for|while|until)\b[^\n]*;\s*do\s*$/m.test(sample) && /^\s*done\s*(?:#.*)?$/m.test(sample)) * 4
    + Number(/^\s*case\s+.+\s+in\s*$/m.test(sample) && /^\s*esac\s*(?:#.*)?$/m.test(sample)) * 4
    + Number(/\$\{[\w][^}\n]*\}|\$\([^\n)]+\)/.test(sample))
    + Number(/^\s*(?:export|local|readonly)\s+\w+=|^\s*set\s+-[a-z]+/m.test(sample));
  const python = Number(/^([ \t]*)(?:async\s+)?(?:def\s+\w+\([^\n]*\)(?:\s*->[^:\n]+)?|class\s+\w+(?:\([^\n]*\))?):[ \t]*(?:#.*)?\n\1[ \t]+\S/m.test(sample)) * 4
    + Number(/^(?:from\s+[\w.]+\s+import\s+\w+|import\s+[\w.]+)\s*$/m.test(sample));
  let json = 0;
  if (source.length <= sampleLimit && /^\s*[{[]/.test(sample)) {
    try {
      if (Object.keys(JSON.parse(sample)).length) json = 6;
    } catch { /* Not a complete JSON document. */ }
  }
  const xml = /^\s*<([A-Za-z_][\w:.-]*)(?:\s+[^<>]*)?>[\s\S]*<\/\1>\s*$/.test(sample)
    && /<[A-Za-z_][\w:.-]*(?:\s+[^<>]*)?\s*\/?>[\s\S]*<[A-Za-z_]/.test(sample) ? 5 : 0;

  const javascript = /^\s*(?:(?:export|async)\s+)*(?:const|let|var)\s+[$\w]+\s*=|^\s*(?:export\s+)?(?:async\s+)?function\s+[$\w]+\s*\(/m.test(sample);
  const typescript = /^\s*(?:export\s+)?(?:interface\s+\w+\s*(?:extends[^\n{]+)?\{|type\s+\w+\s*=)/m.test(sample)
    || /\b(?:const|let|var)\s+\w+\s*:\s*(?:string|number|boolean|unknown)\b/.test(sample);
  const scores = [
    ['bash', shell], ['python', python], ['json', json], ['xml', xml],
    ['javascript', javascript && /=>|\b(?:console\.\w+|require)\s*\(|^\s*import\s+.+\s+from\s+['"]/m.test(sample) ? 4 : 0],
    ['typescript', typescript && (javascript || /^\s*[\w]+\??:\s*(?:string|number|boolean|unknown)\b/m.test(sample)) ? 6 : 0],
    ['go', /^package\s+\w+\s*$/m.test(sample) && /^func\s+(?:\([^\n]*\)\s*)?\w+\s*\(/m.test(sample) ? 5 : 0],
    ['rust', /^\s*(?:pub\s+)?(?:async\s+)?fn\s+\w+\s*\(/m.test(sample) && /\b(?:println|format|vec)!\s*[([{]|\blet\s+mut\b|^\s*use\s+\w+::/m.test(sample) ? 5 : 0],
    ['java', /\b(?:public|private|protected)\s+(?:(?:final|abstract)\s+)?class\s+\w+/.test(sample) && /\bpublic\s+static\s+void\s+main\s*\(|^\s*import\s+(?:java|javax)\./m.test(sample) ? 5 : 0],
    ['cpp', /^\s*#\s*include\s*[<"]/m.test(sample) && /\bstd::\w+|\btemplate\s*<\s*(?:class|typename)\b/.test(sample) ? 6 : 0],
    ['c', /^\s*#\s*include\s*<(?:stdio|stdlib|string|stdint|stdbool|assert)\.h>/m.test(sample) && /\bint\s+main\s*\(|\b(?:printf|malloc|free)\s*\(/.test(sample) ? 4 : 0],
    ['sql', /^\s*(?:SELECT\s+[\s\S]+?\s+FROM\s+[\w"`]+[\s\S]*;|INSERT\s+INTO\s+\w+[\s\S]+?\bVALUES\s*\(|CREATE\s+TABLE\s+\w+\s*\()/im.test(sample) ? 4 : 0],
    ['ruby', /^\s*def\s+\w+[!?=]?(?:\([^\n]*\))?\s*$/m.test(sample) && /^\s*end\s*$/m.test(sample) && /\b(?:puts|require_relative)\s|\.each\s+do\s*\|/.test(sample) ? 5 : 0],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  if (scores[0][1] >= 4 && scores[0][1] - scores[1][1] >= 2) return scores[0][0];
}
