export function sanitizeBusinessText(text:string,identifiers:Iterable<string>=[]):string{
 let clean=text.replace(/[A-Za-z]:[\\/][\w./\\@-]+/g,'').replace(/\b[\w@.-]+(?:[\\/][\w@.-]+)*\.(?:tsx?|jsx?|py|java|go|sql|json|ya?ml)\b/gi,'').replace(/(?:[A-Za-z]:[\\/]|\.\.?\/|\/)[\w./\\@-]+/g,'');
 for(const name of [...new Set(identifiers)].filter(Boolean).sort((a,b)=>b.length-a.length)){
 const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 clean=clean.replace(new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`,'g'),'');
 }
 return clean.replace(/\b[A-Za-z_$][\w$]*(?:DTO|Dao|Repository|Controller|Service)\b/g,'').replace(/`+/g,'').replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').trim();
}


