// The species list report: from filter values to the HTML document. No DOM, no database.

import { isCurrentName } from '../services/fungiService.js';

// Selector on the samples for the filters of the form
function buildSelector({ dateFrom, dateTo, useCoordinates, localities = [], collectors = [] }) {
  const selector = {};
  if (dateFrom || dateTo) {
    selector.collectionDate = { ...(dateFrom && { $gte: dateFrom }), ...(dateTo && { $lte: dateTo }) };
  }
  if (useCoordinates) selector.localityCoordinates = { $exists: true };
  else if (localities.length) selector.locality = { $in: localities };
  if (collectors.length) selector.collector = { $in: collectors };
  return selector;
}

function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const rad = degrees => degrees * Math.PI / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Samples whose "lat, lng" coordinates fall in the circle (those without are left out)
function withinRadius(samples, { lat, lng }, radiusKm) {
  return samples.filter(sample => {
    const [sampleLat, sampleLng] = String(sample.localityCoordinates || '').split(',').map(parseFloat);
    return distanceKm(lat, lng, sampleLat, sampleLng) <= radiusKm;
  });
}

// One entry per genus + species, alphabetically; incomplete records are skipped
function uniqueSpecies(samples) {
  const found = new Map();
  for (const { taxonGenus: genus, taxonSpecies: species, authority = '' } of samples) {
    const key = `${genus} ${species}`;
    if (genus && species && !found.has(key)) found.set(key, { genus, species, authority });
  }
  return [...found.values()].sort((a, b) =>
    a.genus.localeCompare(b.genus) || a.species.localeCompare(b.species));
}

// Adds lineage and, for synonyms, the current name from the census
async function withCensusDetails(speciesList, getCensusTaxon) {
  return Promise.all(speciesList.map(async entry => {
    const doc = await getCensusTaxon(entry.genus, entry.species);
    if (!doc) return entry;
    if (isCurrentName(doc)) return { ...entry, lineage: doc.lineage };
    return {
      ...entry,
      lineage: doc.lineage,
      currentName: `${doc.acceptedGenus} ${doc.acceptedSpecies}`,
      currentAuth: `${doc.acceptedAuthority} ${doc.acceptedYear}`
    };
  }));
}

// Database strings are text in the report, never markup
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const itDate = date => new Date(date).toLocaleDateString('it-IT');

function renderSpecies({ genus, species, authority, lineage, currentName, currentAuth }) {
  const synonym = currentName ? `
                        <div class="synonym-info">
                            <span class="synonym-label">Sinonimo di:</span><i> ${escapeHtml(currentName)}</i> ${escapeHtml(currentAuth)}
                        </div>` : '';
  return `
                    <div class="species-item">
                        <div class="species-name">
                            <span class="genus">${escapeHtml(genus)}</span>
                            <span class="species">${escapeHtml(species)}</span>
                            ${escapeHtml(authority)}
                        </div>
                        <div class="species-lineage">
                            ${escapeHtml(lineage)}
                        </div>${synonym}
                    </div>`;
}

function renderReport({ species, totalSamples, dateFrom, dateTo, localities = [], collectors = [], cssUrl, now = new Date() }) {
  const from = dateFrom || '1950-01-01';
  const to = dateTo || now.toISOString().split('T')[0];
  const dateRange = from === to ? `del ${itDate(from)}` : `dal ${itDate(from)} al ${itDate(to)}`;

  return `<!DOCTYPE html>
<html lang="it">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Lista Specie Fungine - ${dateRange}</title>
    <link rel="stylesheet" href="${escapeHtml(cssUrl)}">
</head>

<body>
    <div class="container">
        <div class="header">
            <h1>Lista Specie Fungine</h1>
            <p>Campioni raccolti ${dateRange}</p>
            ${localities.length ? `<p>Raccolti in località: ${escapeHtml(localities.join(' - '))}</p>` : ''}
            ${collectors.length ? `<p>Raccolti da ${escapeHtml(collectors.join(', '))}</p>` : ''}
        </div>

        <div class="stats">
            <strong>${species.length} specie</strong> identificate da <strong>${totalSamples} campioni</strong> raccolti
        </div>

        <div class="species-list">${species.map(renderSpecies).join('')}
        </div>

        <div class="footer">
            Generato il ${now.toLocaleDateString('it-IT')} alle ${now.toLocaleTimeString('it-IT')}
        </div>
    </div>
</body>

</html>`;
}

export { buildSelector, withinRadius, uniqueSpecies, withCensusDetails, renderReport };
