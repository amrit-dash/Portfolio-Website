/* JSON as compressed bytes, for records that could be too large or too deep for Firestore's
   own fields. */

const zlib = require('node:zlib');

const MAX_BYTES = 1000e3; // a document may have 1 MiB, its name and other fields included

// -> a Buffer, or null when it is too large all the same
function pack(value) {
  const packed = zlib.brotliCompressSync(JSON.stringify(value), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_LGWIN]: 22 },
  });
  return packed.length <= MAX_BYTES ? packed : null;
}

const unpack = (packed) => JSON.parse(zlib.brotliDecompressSync(packed).toString('utf8'));

module.exports = { pack, unpack };
