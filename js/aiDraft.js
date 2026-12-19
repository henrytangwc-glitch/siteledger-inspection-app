/**
 * Hybrid AI-Assisted Drafting Engine for Property & Facility Inspections.
 * - Mode 1 (Default / Offline): Built-in domain-tuned smart drafting engine requiring zero API key.
 * - Mode 2 (Optional BYOK): Live multimodal drafting via Gemini API or OpenAI API using attached photos + notes.
 */

const DOMAIN_RULES = [
  {
    pattern: /\b(trash|rubbish|litter|dirty|dirt|dust|grease|spill|odor|odour|smell|unclean|hygiene|sanitiz|mop|sweep|washroom|toilet\s*clean|bin|garbage|pest|cobweb|debris)/i,
    category: 'Cleaning',
    severity: 'minor',
    problemPrefix: 'A housekeeping and cleanliness deficiency was observed',
    detailPhrase:
      'Accumulated dirt, waste, or unhygienic surface conditions detract from property standards and may create slip, odor, or pest concerns.',
    action:
      'Dispatch the cleaning team to thoroughly clean, sanitize, and clear the affected area, and review routine housekeeping schedules for this zone.',
  },
  {
    pattern: /\b(garden|plant|tree|shrub|hedge|lawn|grass|weed|planter|irrigation|sprinkler\s*head|soil|foliage|branch|prune|pruning|landscape|landscaping|overgrown|dead\s*plant|flowerbed)/i,
    category: 'Gardening',
    severity: 'minor',
    problemPrefix: 'A landscaping and grounds maintenance issue was documented',
    detailPhrase:
      'Overgrown vegetation, dead foliage, or impaired irrigation affects exterior presentation and may obstruct pathways or drainage.',
    action:
      'Schedule the gardening and landscaping contractor to prune, clear weeds/dead foliage, inspect irrigation lines, and restore landscaped areas.',
  },
  {
    pattern: /\b(security|cctv|camera|lock|latch|access\s*card|keycard|intercom|gate|fence|guard|patrol|intrusion|burglar|unsecured|broken\s*lock|tailgat|access\s*control|door\s*ajar)/i,
    category: 'Security',
    severity: 'critical',
    problemPrefix: 'A site security and access-control vulnerability was identified',
    detailPhrase:
      'Compromised locks, malfunctioning access hardware, or impaired surveillance coverage increases unauthorized entry and safety risks.',
    action:
      'Notify security management immediately to secure the area, repair or replace faulty access/surveillance hardware, and verify full system operation.',
  },
  {
    pattern: /\b(panel|breaker|electric|wire|wiring|outlet|gfci|shock|knockout|conduit|voltage|spark|switch|circuit)/i,
    category: 'Facilities maintenance',
    severity: 'critical',
    problemPrefix: 'An electrical system deficiency presenting a potential safety hazard was identified',
    detailPhrase:
      'Improper enclosure protection, circuit identification, or wiring conditions increase electrical shock, fire, and maintenance hazards.',
    action:
      'Engage a licensed electrical contractor immediately to correct the deficiency in accordance with applicable electrical safety codes and verify circuit integrity.',
  },
  {
    pattern: /\b(fire|extinguisher|sprinkler|alarm|smoke|exit\s*sign|egress|door\s*closer|hydrant|hose\s*reel)/i,
    category: 'Facilities maintenance',
    severity: 'critical',
    problemPrefix: 'A fire and life-safety compliance deficiency was identified',
    detailPhrase:
      'Impaired life-safety equipment, obstructed egress, or non-latching fire assemblies compromise occupant safety and regulatory compliance.',
    action:
      'Remediate immediately via an accredited fire-safety contractor, test system functionality, and update inspection/maintenance logs.',
  },
  {
    pattern: /\b(trip|slip|railing|handrail|guardrail|stair|step|uneven|loose\s*tile|broken\s*glass|hazard)/i,
    category: 'Facilities maintenance',
    severity: 'critical',
    problemPrefix: 'A physical pedestrian safety and fall/trip hazard was observed',
    detailPhrase:
      'Damaged walking surfaces, loose railings, or glazing defects create an immediate injury risk to building occupants and visitors.',
    action:
      'Cordon off or mark the hazard area immediately and perform permanent repair to restore safe, code-compliant conditions.',
  },
  {
    pattern: /\b(leak|water|stain|damp|wet|moisture|seep|drip|mold|mildew|bubbl|peel)/i,
    category: 'Facilities maintenance',
    severity: 'major',
    problemPrefix: 'Evidence of moisture intrusion and surface water damage was observed',
    detailPhrase:
      'Active or recurring moisture exposure risks substrate deterioration, concealed mold growth, and progressive finish failure.',
    action:
      'Trace and remediate the underlying moisture source (plumbing line, condensate drain, or envelope penetration) promptly, verify dryness with a moisture meter, and repair/refinish affected materials.',
  },
  {
    pattern: /\b(roof|flash|flashing|membrane|tpo|shingle|gutter|downspout|parapet|sealant|caulk|ponding|skylight)/i,
    category: 'Facilities maintenance',
    severity: 'major',
    problemPrefix: 'Deterioration of the roofing and waterproofing assembly was documented',
    detailPhrase:
      'Compromised flashing, sealant joints, or drainage components heighten the risk of rainwater ingress into the building envelope.',
    action:
      'Have a qualified roofing contractor remove failed sealant or damaged components, restore watertight flashing/membrane details, and verify positive roof drainage.',
  },
  {
    pattern: /\b(hvac|ac|air\s*con|duct|vent|diffuser|condensate|boiler|chiller|fan\s*coil|thermostat|filter|ahu|pipe|valve|drain|faucet|sink|trap|rust|corro|pump|sump|crack|spall|concrete|wall|paint|drywall|tile|floor|door|window|light|lamp|bulb|lift|elevator)/i,
    category: 'Facilities maintenance',
    severity: 'major',
    problemPrefix: 'A building facilities and maintenance defect was observed',
    detailPhrase:
      'Unaddressed mechanical, plumbing, electrical, or building fabric wear reduces operational reliability and can lead to secondary damage.',
    action:
      'Assign qualified facilities maintenance personnel or a licensed specialist contractor to repair or replace the affected component and confirm normal operation.',
  },
];

function cleanSentence(text) {
  const trimmed = (text || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return '';
  const capitalized = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

export function draftFindingOffline({ rawComments, area, category, severity, photoCount = 0 }) {
  const note = (rawComments || '').trim();
  const matched = DOMAIN_RULES.find((rule) => rule.pattern.test(note));

  const areaPhrase = area && area.trim() ? ` at ${area.trim()}` : '';
  const suggestedCategory = matched ? matched.category : category || 'Others';
  const suggestedSeverity = matched ? matched.severity : severity || 'minor';

  const photoNote =
    photoCount > 0
      ? ` Photographic documentation (${photoCount} image${photoCount > 1 ? 's' : ''}) was captured on site.`
      : '';

  let problemFound;
  if (matched) {
    const cleanedNote = note ? ` Field inspection specifically noted: "${note.replace(/\.+$/, '')}."` : '';
    problemFound = `${matched.problemPrefix}${areaPhrase}.${cleanedNote} ${matched.detailPhrase}${photoNote}`;
  } else if (note) {
    problemFound = `Visual inspection${areaPhrase} identified the following condition: ${cleanSentence(note)} Further verification during scheduled maintenance is advised to prevent progressive deterioration.${photoNote}`;
  } else {
    problemFound = `Condition documented during visual property inspection${areaPhrase}. Add brief field notes to generate a defect-specific technical description.${photoNote}`;
  }

  const recommendedAction = matched
    ? matched.action
    : 'Review the documented condition with facility maintenance personnel, verify root cause on site, and schedule corrective repair as appropriate.';

  return {
    problemFound,
    recommendedAction,
    suggestedCategory,
    suggestedSeverity,
    mode: 'offline',
  };
}

export function draftExecutiveSummaryOffline(report) {
  const findings = report.findings || [];
  const counts = { critical: 0, major: 0, minor: 0, observation: 0 };
  const areas = new Set();
  const categories = new Set();

  for (const f of findings) {
    if (counts[f.severity] !== undefined) counts[f.severity]++;
    if (f.area) areas.add(f.area.trim());
    if (f.category) categories.add(f.category);
  }

  const propLabel = report.propertyName || report.propertyAddress || 'the subject property';
  const dateLabel = report.inspectionDate ? ` on ${report.inspectionDate}` : '';

  if (findings.length === 0) {
    return {
      executiveSummary: `A visual property and facility inspection was conducted at ${propLabel}${dateLabel}. No actionable deficiencies have been logged in this report at the time of drafting.`,
      mode: 'offline',
    };
  }

  const parts = [];
  if (counts.critical > 0) parts.push(`${counts.critical} Critical safety/immediate item${counts.critical > 1 ? 's' : ''}`);
  if (counts.major > 0) parts.push(`${counts.major} Major repair item${counts.major > 1 ? 's' : ''}`);
  if (counts.minor > 0) parts.push(`${counts.minor} Minor maintenance item${counts.minor > 1 ? 's' : ''}`);
  if (counts.observation > 0) parts.push(`${counts.observation} General observation${counts.observation > 1 ? 's' : ''}`);

  const catList = Array.from(categories).slice(0, 4).join(', ');
  const areaSample = Array.from(areas).slice(0, 3).join('; ');

  const urgencySentence =
    counts.critical > 0
      ? 'Immediate corrective action is recommended for all Critical safety items prior to routine maintenance work.'
      : counts.major > 0
        ? 'Prompt corrective remediation is recommended for all Major deficiencies to prevent progressive property damage.'
        : 'All documented items are routine or informational in nature and may be addressed within standard preventative maintenance cycles.';

  const executiveSummary =
    `A visual property and facility inspection of ${propLabel} was completed${dateLabel}` +
    `${areaSample ? ` covering areas including ${areaSample}` : ''}. ` +
    `A total of ${findings.length} finding${findings.length > 1 ? 's were' : ' was'} documented: ${parts.join(', ')}` +
    `${catList ? `, primarily involving ${catList}` : ''}. ${urgencySentence}`;

  return { executiveSummary, mode: 'offline' };
}

function extractJsonObject(text) {
  const cleaned = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('Model response did not contain valid JSON.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function splitDataUrl(dataUrl) {
  const match = (dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

async function callGemini({ apiKey, model, prompt, photos = [] }) {
  const modelName = (model || 'gemini-2.5-flash').trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const parts = [{ text: prompt }];
  for (const photo of photos.slice(0, 2)) {
    const parsed = splitDataUrl(photo.annotatedDataUrl || photo.originalDataUrl);
    if (parsed) {
      parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.base64 } });
    }
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.25,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 180) || res.statusText}`);
  }
  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Empty response from Gemini API.');
  return extractJsonObject(text);
}

async function callOpenAI({ apiKey, model, prompt, photos = [] }) {
  const modelName = (model || 'gpt-4o-mini').trim();
  const content = [{ type: 'text', text: prompt }];
  for (const photo of photos.slice(0, 2)) {
    const dataUrl = photo.annotatedDataUrl || photo.originalDataUrl;
    if (dataUrl && dataUrl.startsWith('data:image/')) {
      content.push({ type: 'image_url', image_url: { url: dataUrl, detail: 'low' } });
    }
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelName,
      temperature: 0.25,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You are a senior building & property inspection engineer. Always respond with valid JSON only.',
        },
        { role: 'user', content },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 180) || res.statusText}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response from OpenAI API.');
  return extractJsonObject(text);
}

/**
 * Main entry point: drafts a formal property inspection finding using configured AI provider
 * or falls back cleanly to the built-in offline smart enhancer.
 */
export async function draftFindingWithAI({ rawComments, area, category, severity, photos = [], settings }) {
  const provider = settings?.aiProvider || 'offline';
  const apiKey = (settings?.aiApiKey || '').trim();

  if (provider === 'offline' || !apiKey) {
    return draftFindingOffline({
      rawComments,
      area,
      category,
      severity,
      photoCount: photos.length,
    });
  }

  const prompt = `Analyze the inspector's field notes and attached site photo(s) for a property / facility inspection report.
Location / Area: ${area || 'Not specified'}
Current Category: ${category || 'Not specified'}
Current Severity: ${severity || 'Not specified'}
Inspector Raw Comments: ${rawComments || 'None provided — describe visible defect from photo.'}

Return a JSON object with exact keys:
{
  "problemFound": "2-3 concise, formal professional inspection sentences describing the exact defect observed and its risk.",
  "recommendedAction": "1-2 actionable sentences specifying remediation steps and urgency.",
  "suggestedSeverity": "one of: critical, major, minor, observation",
  "suggestedCategory": "one of: Cleaning, Facilities maintenance, Gardening, Security, Others"
}`;

  const parsed =
    provider === 'gemini'
      ? await callGemini({ apiKey, model: settings.aiModel, prompt, photos })
      : await callOpenAI({ apiKey, model: settings.aiModel, prompt, photos });

  return {
    problemFound: String(parsed.problemFound || '').trim(),
    recommendedAction: String(parsed.recommendedAction || '').trim(),
    suggestedSeverity: ['critical', 'major', 'minor', 'observation'].includes(parsed.suggestedSeverity)
      ? parsed.suggestedSeverity
      : severity,
    suggestedCategory: parsed.suggestedCategory || category,
    mode: provider,
  };
}

export async function draftExecutiveSummaryWithAI({ report, settings }) {
  const provider = settings?.aiProvider || 'offline';
  const apiKey = (settings?.aiApiKey || '').trim();

  if (provider === 'offline' || !apiKey) {
    return draftExecutiveSummaryOffline(report);
  }

  const findingsBrief = (report.findings || [])
    .map(
      (f, idx) =>
        `${idx + 1}. [${f.severity.toUpperCase()} | ${f.category}] Area: ${f.area || 'N/A'} | Problem: ${f.problemFound || f.rawComments}`
    )
    .join('\n');

  const prompt = `Write a concise 3-4 sentence formal Executive Summary for a property/facility inspection report.
Property: ${report.propertyName || 'N/A'} (${report.propertyType || ''})
Address: ${report.propertyAddress || 'N/A'}
Date: ${report.inspectionDate || 'N/A'}
Findings:
${findingsBrief || 'No deficiencies recorded.'}

Return JSON with exact key: { "executiveSummary": "..." }`;

  const parsed =
    provider === 'gemini'
      ? await callGemini({ apiKey, model: settings.aiModel, prompt, photos: [] })
      : await callOpenAI({ apiKey, model: settings.aiModel, prompt, photos: [] });

  return {
    executiveSummary: String(parsed.executiveSummary || '').trim(),
    mode: provider,
  };
}
