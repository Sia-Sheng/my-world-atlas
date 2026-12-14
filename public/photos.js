/* Ordered city photo collections; ES2017, shared by web and mini-tool. */
(function(root){
 'use strict';
 const MAX=10;
 function read(record,validate){
  const photos=Array.isArray(record.photos)?record.photos:(record.photo?[record.photo]:[]);
  if(photos.length>MAX||!photos.every(function(p){return typeof p==='string'&&p.length>0&&validate(p);}))throw Error('照片格式无效，每座城市最多 10 张');
  return photos.slice();
 }
 root.WorldPhotos={MAX:MAX,isImageFile:function(file){const type=String(file.type||'').toLowerCase();return /^image\/(jpeg|jpg|png|webp|heic|heif)$/.test(type)||(!type&&/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name||''));},read:read,valid:function(record,validate){try{if(record.photos!==undefined&&!Array.isArray(record.photos))return false;if(record.photo!==undefined&&(typeof record.photo!=='string'||!validate(record.photo)))return false;read(record,validate);return true;}catch(error){return false;}},
 add:function(current,incoming){return current.concat(incoming).slice(0,MAX);},
 remove:function(current,index){return current.filter(function(photo,i){return i!==index;});}};
}(typeof window!=='undefined'?window:globalThis));
