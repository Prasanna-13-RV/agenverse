import { useEffect, useRef, useState } from 'react';

export function useOfficeImages() {
  const [images, setImages] = useState([]);
  const [message, setMessage] = useState('');
  const current = useRef([]);
  const generation = useRef(0);
  const queue = useRef(Promise.resolve());
  const counter = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const add = (files) => {
    const version = generation.current;
    queue.current = queue.current.then(async () => {
      for (const file of files) {
        if (version !== generation.current) return;
        if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) { setMessage('Only PNG, JPEG, GIF and WebP images can be attached.'); continue; }
        if (file.size > 5 * 1024 * 1024) { setMessage('Each image must be under 5 MB.'); continue; }
        if (current.current.length >= 4) { setMessage('You can attach up to 4 images.'); break; }
        const extension = file.type.split('/')[1].replace('jpeg', 'jpg');
        const name = file.name && file.name !== 'image.png' ? file.name : `pasted-${++counter.current}.${extension}`;
        try {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
            reader.onerror = () => reject(new Error('The image could not be read.'));
            reader.readAsDataURL(file);
          });
          if (version !== generation.current) return;
          current.current = [...current.current, { name, mimeType: file.type, data }];
          setImages(current.current); setMessage('');
        } catch (error) { if (version === generation.current) setMessage(error.message); }
      }
    });
    return queue.current;
  };
  const remove = (index) => {
    current.current = current.current.filter((_, position) => position !== index);
    setImages(current.current);
  };
  const clear = () => { generation.current++; current.current = []; setImages([]); setMessage(''); };
  return { images, message, add, remove, clear };
}
