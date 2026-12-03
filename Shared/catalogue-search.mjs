const aliases = [
  ['sugar', 'chini', 'cheeni', 'चीनी'],
  ['parle g', 'parleg', 'parley'],
  ['biscuit', 'biscuits', 'biskut', 'बिस्कुट'],
  ['mustard oil', 'sarso oil', 'sarson oil', 'sarso tel', 'sarson ka tel', 'sarson', 'sarso', 'सरसों का तेल', 'सरसों'],
  ['rice', 'chawal', 'chaawal', 'चावल'],
  ['wheat flour', 'atta', 'aata', 'आटा'],
  ['lentil', 'lentils', 'dal', 'dhal', 'daal', 'दाल'],
  ['tea', 'chai', 'chaay', 'चाय'],
  ['salt', 'namak', 'नमक'],
  ['turmeric', 'haldi', 'हल्दी'],
  ['soap', 'sabun', 'साबुन'],
  ['broom', 'jhadu', 'jhaadu', 'झाड़ू'],
  ['bangle', 'bangles', 'chudi', 'churi', 'चूड़ी'],
  ['earring', 'earrings', 'jhumka', 'jhumke', 'झुमका'],
  ['jewellery', 'jewelry', 'gehne', 'गहने'],
  ['bucket', 'balti', 'बाल्टी'],
  ['bottle', 'bottles', 'botal', 'बोतल'],
  ['container', 'containers', 'dabba', 'डब्बा'],
];

export function normalizeSearch(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\u200c\u200d]/gu, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const singular = word => word.length > 4 && /^[a-z]+$/.test(word)
  ? word.endsWith('ies') ? word.slice(0,-3)+'y'
    : /(?:sh|ch|x|ss)es$/.test(word) ? word.slice(0,-2)
      : word.endsWith('s') && !word.endsWith('ss') ? word.slice(0,-1) : word
  : word;
const words = text => text.split(' ').filter(Boolean).map(singular);
const includesPhrase = (text, phrase) => (' '+text+' ').includes(' '+phrase+' ');
const dictionary = aliases.map(group=>group.map(normalizeSearch));

// Bounded edit distance with adjacent transpositions. Short tokens require exact prefixes.
function similar(from, to) {
  if (from === to || to.startsWith(from) && from.length >= 3) return true;
  const limit = from.length >= 8 ? 2 : from.length >= 4 ? 1 : 0;
  if (!limit || Math.abs(from.length-to.length) > limit || /^\d+$/.test(from)) return false;
  let older, prior = Array.from({length:to.length+1},(_item,index)=>index);
  for (let i=1;i<=from.length;i++) {
    const next=[i];
    for (let j=1;j<=to.length;j++) {
      const swap=i>1&&j>1&&from[i-1]===to[j-2]&&from[i-2]===to[j-1];
      next[j]=Math.min(prior[j]+1,next[j-1]+1,prior[j-1]+Number(from[i-1]!==to[j-1]),swap?older[j-2]+1:Infinity);
    }
    older=prior;
    prior=next;
  }
  return prior[to.length]<=limit;
}

const categoryNames=categories=>new Map(categories.map(row=>[String(row._id),[row.name,row.nameHi].filter(Boolean)]));
function searchEntry(product,groups) {
    const names=[product.name,product.nameHi].map(normalizeSearch).filter(Boolean);
    const brand=normalizeSearch(product.brand);
    const titleWords=words([...names,brand].join(' '));
    const labels=[...(groups.get(String(product.category))||[]),...(groups.get(String(product.subcategory))||[]),...(product.tags||[]),...(product.searchKeywords||[])].map(normalizeSearch);
    const tokens=new Set(words(labels.join(' ')));
    const description=new Set(words(normalizeSearch(product.description)));
    const matches=dictionary.filter(group=>group.some(alias=>[...names,brand].some(text=>includesPhrase(text,alias))));
    const codes=[product.sku,product.barcode,...(product.scanCodes||[])].filter(Boolean).map(normalizeSearch);
    return {product,names,brand,titleWords,tokens,description,matches,codes};
}
export function indexProducts(products, categories = []) {
  const groups=categoryNames(categories);
  return products.map(row=>searchEntry(row,groups));
}

function rankFor(input) {
  const term=normalizeSearch(input);
  if(!term)return ()=>Infinity;
  const query=words(term);
  const short=term.length<3;
  return row=>{
    if(row.names.includes(term)||row.codes.includes(term))return 0;
    if(row.names.some(name=>name.startsWith(term)))return 1;
    if(short)return Infinity;
    if(row.names.some(name=>includesPhrase(name,term)||name.includes(term))||
      query.every(word=>row.titleWords.some(token=>token.startsWith(word))))return 2;
    if(row.brand===term||row.matches.some(group=>group.includes(term)))return 3;
    if(query.every(word=>row.titleWords.some(token=>similar(word,token))))return 4;
    if(query.every(word=>row.tokens.has(word)))return 5;
    if(query.every(word=>row.description.has(word))&&query.some(word=>word.length>=4))return 6;
    return Infinity;
  };
}
export function createCatalogueRanker(input,categories) {
  const groups=categoryNames(categories),rank=rankFor(input);
  return product=>rank(searchEntry(product,groups));
}
export function rankProducts(index, input, stockLast = false) {
  const rank=rankFor(input);
  return index.map(row=>({product:row.product,score:rank(row)})).filter(row=>Number.isFinite(row.score))
    .sort((a,b)=>(stockLast?Number(!a.product.available)-Number(!b.product.available):0)||a.score-b.score);
}
