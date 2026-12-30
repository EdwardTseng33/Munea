import sys,glob,os,io,base64
from PIL import Image
d=sys.argv[1]; G={}
for f in sorted(glob.glob(d+'/**/*.png',recursive=True)):
    n=os.path.basename(f)[:-4]
    try: im=Image.open(f).convert('RGB')
    except Exception as e: print('bad',n,e); continue
    G.setdefault('-'.join(n.split('-')[:2]),[]).append((n,im.resize((360,round(im.height*360/im.width)))))
for g,L in G.items():
    for k in range(0,len(L),7):
        P=L[k:k+7]; s=Image.new('RGB',(366*len(P),max(i.height for _,i in P)),(200,0,120))
        for i,(_,m) in enumerate(P): s.paste(m,(i*366,0))
        b=io.BytesIO(); s.save(b,'JPEG',quality=78); t=base64.b64encode(b.getvalue()).decode(); print('=====IMG %s-%d %s====='%(g,k//7,','.join(n for n,_ in P)))
        for j in range(0,len(t),4000): print(t[j:j+4000])
        print('=====END=====')
