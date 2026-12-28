import type { ParsedEmailSuggestion } from '@clientflow/shared';
import { DateTime } from 'luxon';

/**
 * Heuristic extraction from a pasted enquiry email. The result is only a
 * suggestion that pre-fills the form; a person reviews it before anything is
 * saved. The input is untrusted text and is never executed or rendered as HTML.
 */

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)\d{3,4}[\s-]?\d{3,4}/;
const MONTHS =
  'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';

function parseDate(text: string): string | null {
  const patterns: { re: RegExp; formats: string[] }[] = [
    { re: /\b(\d{4}-\d{2}-\d{2})\b/, formats: ['yyyy-MM-dd'] },
    {
      re: new RegExp(`\\b(\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\s+\\d{4})\\b`, 'i'),
      formats: ['d MMMM yyyy', 'd MMM yyyy'],
    },
    {
      re: new RegExp(`\\b((?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})\\b`, 'i'),
      formats: ['MMMM d yyyy', 'MMM d yyyy'],
    },
    { re: /\b(\d{1,2}\/\d{1,2}\/\d{4})\b/, formats: ['d/M/yyyy'] },
  ];
  for (const { re, formats } of patterns) {
    const match = re.exec(text);
    if (!match?.[1]) continue;
    const cleaned = match[1]
      .replace(/(\d)(st|nd|rd|th)/i, '$1')
      .replace(',', '')
      .replace(/\s+/g, ' ')
      .replace(/\bSept\b/i, 'Sep');
    for (const format of formats) {
      const dt = DateTime.fromFormat(cleaned, format, { locale: 'en-AU' });
      if (dt.isValid) return dt.toISODate();
    }
  }
  return null;
}

function guessType(text: string): string | null {
  const t = text.toLowerCase();
  if (/\b(wedding|elop(e|ement)|engagement|ceremony|reception)\b/.test(t)) return 'wedding';
  if (
    /\b(headshots? for (our|the) team|corporate|conference|brand(ing)? shoot|company|staff photos)\b/.test(t)
  )
    return 'corporate';
  if (/\b(portrait|headshot|family|newborn|maternity)\b/.test(t)) return 'portrait';
  if (/\b(party|gala|launch|birthday|event)\b/.test(t)) return 'event';
  return null;
}

function guessVenue(text: string): string | null {
  const match =
    /\b(?:at|venue(?: is)?:?|held at)\s+((?:the\s+)?[A-Z][\w'’&-]+(?:\s+(?:[A-Z][\w'’&-]+|of|on|the))*)/.exec(
      text,
    );
  const venue = match?.[1]?.replace(/\s+(of|on|the)$/i, '').trim();
  return venue && venue.length > 2 && venue.length < 80 ? venue : null;
}

function guessName(text: string, email: string | null): string | null {
  const from = /^from:\s*"?([^"<\n]+?)"?\s*<[^>]+>/im.exec(text);
  if (from?.[1]) return from[1].trim();
  const named =
    /\b(?:my name is|i'm|i am|this is)\s+([A-Z][a-z]+(?:\s+(?:&|and)\s+[A-Z][a-z]+|\s+[A-Z][a-z]+)?)/.exec(
      text,
    );
  if (named?.[1]) return named[1].trim();
  const signoff =
    /(?:thanks|thank you|cheers|regards|warmly|best)[,!.]?\s*\n+\s*([A-Z][a-z]+(?:\s+(?:&|and)\s+[A-Z][a-z]+|\s+[A-Z][a-z]+)?)\s*$/im.exec(
      text,
    );
  if (signoff?.[1]) return signoff[1].trim();
  if (email) {
    const local = email
      .split('@')[0]!
      .replace(/[._-]+/g, ' ')
      .replace(/\d+/g, '')
      .trim();
    if (local && /^[a-z ]+$/i.test(local)) return local.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return null;
}

export async function parseEnquiryEmail(
  raw: string,
  lookupClient: (email: string) => Promise<{ id: string; name: string } | null>,
): Promise<ParsedEmailSuggestion> {
  const text = raw.replace(/\r\n/g, '\n').slice(0, 20_000);
  const email = EMAIL.exec(text)?.[0]?.toLowerCase() ?? null;
  const withoutEmails = text.replace(new RegExp(EMAIL.source, 'gi'), ' ');
  const phoneMatch = PHONE.exec(
    withoutEmails.replace(/\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, ' '),
  );
  const phone = phoneMatch && phoneMatch[0].replace(/\D/g, '').length >= 8 ? phoneMatch[0].trim() : null;
  const body = text
    .split('\n')
    .filter((line) => !/^(from|to|subject|date|sent|cc):/i.test(line.trim()))
    .join('\n')
    .trim();
  return {
    name: guessName(text, email),
    email,
    phone,
    eventDate: parseDate(text),
    eventType: guessType(text),
    venue: guessVenue(body),
    message: body.slice(0, 8000),
    existingClient: email ? await lookupClient(email) : null,
  };
}
