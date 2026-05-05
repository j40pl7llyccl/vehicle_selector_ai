/**
 * Utility for image processing before AI inference.
 */

export async function resizeImage(base64: string, maxWidth: number = 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      let width = img.width;
      let height = img.height;

      // Keep aspect ratio
      if (width > maxWidth) {
        height = (maxWidth / width) * height;
        width = maxWidth;
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Failed to get canvas context'));
        return;
      }
      
      // Draw with white background for transparency safety
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      
      const result = canvas.toDataURL('image/jpeg', 0.6); // Lower quality for faster processing
      resolve(result);
    };
    img.onerror = (e) => {
      console.error('Resize load error:', e);
      reject(new Error(`Failed to load image for resizing. ${base64.substring(0, 30)}...`));
    };
    img.src = base64;
  });
}

/**
 * Combines two images side-by-side with resizing.
 * Accepts either base64 strings or Object URLs.
 */
export async function combineImagesResized(imgB: string, imgC: string, maxWidthPerImage: number = 800): Promise<string> {
  return new Promise((resolve, reject) => {
    const imageB = new Image();
    const imageC = new Image();

    let loaded = 0;
    const checkLoaded = () => {
      loaded++;
      if (loaded === 2) {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context not available'));
          return;
        }

        // Calculate resized dimensions for each
        const scaleB = Math.min(1, maxWidthPerImage / imageB.width);
        const wB = imageB.width * scaleB;
        const hB = imageB.height * scaleB;

        const scaleC = Math.min(1, maxWidthPerImage / imageC.width);
        const wC = imageC.width * scaleC;
        const hC = imageC.height * scaleC;

        const totalWidth = wB + wC;
        const totalHeight = Math.max(hB, hC);

        canvas.width = totalWidth;
        canvas.height = totalHeight;

        // Background
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, totalWidth, totalHeight);

        // Draw images
        ctx.drawImage(imageB, 0, 0, wB, hB);
        ctx.drawImage(imageC, wB, 0, wC, hC);

        // Labels
        ctx.font = 'bold 24px Arial';
        ctx.fillStyle = 'red';
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 4;
        
        ctx.strokeText('FOLDER B', 10, 30);
        ctx.fillText('FOLDER B', 10, 30);
        
        ctx.strokeText('FOLDER C', wB + 10, 30);
        ctx.fillText('FOLDER C', wB + 10, 30);

        const result = canvas.toDataURL('image/jpeg', 0.8);
        resolve(result);
      }
    };

    imageB.onload = checkLoaded;
    imageC.onload = checkLoaded;
    imageB.onerror = () => reject(new Error('Failed to load image B for combining'));
    imageC.onerror = (e) => {
      console.error('Combine image C error:', e);
      reject(new Error('Failed to load image C. Please ensure the image is valid.'));
    };
    
    imageB.src = imgB;
    imageC.src = imgC;
  });
}
