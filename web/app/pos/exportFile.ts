export function exportPosFile(blob:Blob,name:string){
 if(document.documentElement.getAttribute("data-hiprima-native-files")==="ready"){
   document.dispatchEvent(new CustomEvent("hiprima:file-export",{detail:{blob,name}}));return;
 }
 const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;
 document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
}
