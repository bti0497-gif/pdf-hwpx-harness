import {createHash} from 'node:crypto';
import {createCanvas, ImageData, loadImage} from '@napi-rs/canvas';
import {MAX_PDF_IMAGE_PIXELS} from '../engine/pdfImageLimits.js';

const hash = (canvas, ctx) => createHash('sha256').update(`${canvas.width}x${canvas.height}:`)
    .update(ctx.getImageData(0, 0, canvas.width, canvas.height).data).digest('hex');

// Independently paint the PDF image operator into its bounding rectangle.
// This models the source placement without using writer bytes or tolerances.
export async function placedImageHashes(image, rgba, matrix, bbox) {
    const [a,b,c,d,e,f] = matrix;
    const [left,top,right,bottom] = bbox;
    const width = right-left, height = bottom-top, area = width*height;
    const nativeScale = Math.min(Math.max(image.width/Math.hypot(a,b), image.height/Math.hypot(c,d)),
        Math.sqrt(MAX_PDF_IMAGE_PIXELS/area));
    if (!Number.isFinite(nativeScale) || nativeScale <= 0 || area <= 0 || Math.abs(a*d-b*c)<1e-12) return [];
    const source = createCanvas(image.width, image.height);
    const result = [];
    try {
        source.getContext('2d').putImageData(new ImageData(rgba,image.width,image.height),0,0);
        for (const scale of new Set([nativeScale, Math.min(nativeScale,330/72)])) {
            let w=Math.max(1,Math.ceil(width*scale)), h=Math.max(1,Math.ceil(height*scale));
            if(w*h>MAX_PDF_IMAGE_PIXELS){
                const fit=Math.sqrt(MAX_PDF_IMAGE_PIXELS/(w*h));
                w=Math.max(1,Math.floor(w*fit));
                h=Math.max(1,Math.floor(h*fit));
            }
            const output=createCanvas(w,h), decoded=createCanvas(w,h);
            try {
                const ctx=output.getContext('2d'), sx=w/width, sy=h/height;
                ctx.setTransform(sx*a/image.width, sy*b/image.width, -sx*c/image.height, -sy*d/image.height,
                    sx*(c+e-left), sy*(d+f-top));
                ctx.drawImage(source,0,0);
                const reopened=decoded.getContext('2d');
                reopened.drawImage(await loadImage(output.toBuffer('image/png')),0,0);
                result.push({width:w,height:h,method:scale<nativeScale?'pdf-image-object-resampled':'pdf-image-object',hash:hash(decoded,reopened)});
            } finally { output.width=output.height=decoded.width=decoded.height=0; }
        }
        return result;
    } finally { source.width=source.height=0; }
}
