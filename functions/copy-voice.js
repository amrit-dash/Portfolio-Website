/* How text for the site is written. Used by everything that lets a model write it. */
const COPY_VOICE = 'Write like a person: plain words, contractions, short sentences, concrete facts. Never use em dashes or en dashes (use commas, full stops, colons or a plain hyphen), and no marketing words such as seamless, robust, leverage, showcase, streamline or cutting-edge.';

/* Models use long dashes even when told not to. */
const plainDashes = (text) => text.replace(/(\d)[–—](?=\d)/g, '$1-').replace(/[ \t]*[–—][ \t]*/g, ' - ');

module.exports = { COPY_VOICE, plainDashes };
