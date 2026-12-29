// Taxon names as HTML: the name is italic, the rank markers (var., f., ...) are roman

const RANK = /^(var|subvar|f|fo|forma|subf|subsp|ssp)\.?$/i;

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ('Amanita', 'rubescens var. annulosulphureus')
//   -> '<i>Amanita rubescens</i> var. <i>annulosulphureus</i>'
function formatTaxonName(genus, species) {
  const words = `${genus ?? ''} ${species ?? ''}`.split(/\s+/).filter(Boolean);
  const runs = [];
  for (const word of words) {
    const italic = !RANK.test(word);
    if (runs.at(-1)?.italic === italic) runs.at(-1).words.push(word);
    else runs.push({ italic, words: [word] });
  }
  return runs.map(run => {
    const text = escapeHtml(run.words.join(' '));
    return run.italic ? `<i>${text}</i>` : text;
  }).join(' ');
}

export { escapeHtml, formatTaxonName };
