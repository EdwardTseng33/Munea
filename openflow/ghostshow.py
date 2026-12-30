import subprocess,sys,glob,os,base64
import numpy as np
from PIL import Image,ImageDraw
d=sys.argv[1]
def emit(im,n,q=72):
    p=f'{d}/{n}.jpg'; im.save(p,quality=q); b=base64.b64encode(open(p,'rb').read()).decode()
    print(f'=====IMG {n}====='); [print(b[k:k+4000]) for k in range(0,len(b),4000)]; print('=====END=====')
W,H=300,652
for f in sorted(glob.glob(d+'/*.mp4')):
    n=os.path.basename(f)[:-4]
    raw=subprocess.run(['ffmpeg','-v','error','-i',f,'-vf',f'fps=60,scale={W}:{H}','-f','rawvideo','-pix_fmt','rgb24','-'],capture_output=True).stdout
    a=np.frombuffer(raw,np.uint8).reshape(-1,H,W,3)
    m=a[:,H-9:H-4,8:15].reshape(len(a),-1,3).mean(1) if False else a[:,H-14:H-8,12:17].reshape(len(a),-1,3).mean(1)
    on=(m[:,0]>190)&(m[:,1]<90)&(m[:,2]>190)
    seg=[];i=0
    while i<len(a):
        if on[i]:
            j=i
            while j<len(a) and on[j]: j+=1
            if j-i>20: seg.append((i,j))
            i=j
        else: i+=1
    print(f'=== {n} frames={len(a)} segments={[(round(x/60,2),round(y/60,2)) for x,y in seg]}')
    names=['chat1','home','chat2','dialing','call','ended']
    rows=[(names[k],[s[0]-3+4*q for q in range(12)]) for k,s in enumerate(seg[:6]) if names[k] in('chat1','chat2','call')]
    if rows:
        S=Image.new('RGB',(12*154,len(rows)*344),(40,40,40)); dr=ImageDraw.Draw(S)
        for r,(nm,ix) in enumerate(rows):
            for c,i in enumerate(ix):
                i=min(max(i,0),len(a)-1); S.paste(Image.fromarray(a[i]).resize((151,328)),(c*154,r*344+14)); dr.text((c*154+3,r*344+1),f'{nm} {round((i-ix[0]-3)*1000/60)}ms',fill='white')
        emit(S,n+'-chat')
    # 開場：到第一次點聊聊為止，畫面有變才留一格
    end=seg[0][0] if seg else len(a); fr=range(0,end,2); keep=[]
    for i in fr:
        if not keep or np.abs(a[i][::4,::4].astype(int)-a[keep[-1]][::4,::4].astype(int)).mean()>1.2: keep.append(i)
    keep=keep[:60]; S=Image.new('RGB',(20*92,((len(keep)+19)//20)*206),(40,40,40)); dr=ImageDraw.Draw(S)
    for j,i in enumerate(keep):
        x,y=(j%20)*92,(j//20)*206; S.paste(Image.fromarray(a[i]).resize((89,193)),(x,y+12)); dr.text((x+2,y),'%.2f'%(i/60),fill='white')
    emit(S,n+'-open',62)
