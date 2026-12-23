import subprocess,sys,glob,os,base64
import numpy as np
from PIL import Image
d=sys.argv[1]
for f in sorted(glob.glob(d+'/*.mp4')):
    n=os.path.basename(f)[:-4]
    W,H=132,286
    raw=subprocess.run(['ffmpeg','-v','error','-i',f,'-vf',f'fps=30,scale={W}:{H}','-f','rawvideo','-pix_fmt','rgb24','-'],capture_output=True).stdout
    a=np.frombuffer(raw,np.uint8).reshape(-1,H,W,3)
    # 左緣中段一小塊＝底色（標誌、文字都不在那裡）
    bg=a[:,120:150,2:9].reshape(len(a),-1,3).mean(1)
    mid=a[:,90:190,20:112].reshape(len(a),-1,3).astype(float)
    dark=(mid.mean(2)<225).mean(1)  # 中間有內容的比例
    print(f'=== {n} frames={len(a)}')
    s=0
    for i in range(1,len(a)+1):
        if i==len(a) or np.abs(bg[i]-bg[s]).max()>1.6:
            if i-s>=1: print(f'  {s/30:6.2f}-{i/30:6.2f}s bg=#{"".join("%02X"%round(x) for x in bg[s])} content={dark[s]:.2f}->{dark[i-1]:.2f}')
            s=i
    # 接觸表：從開始離開桌面起，每 0.1 秒一張
    step=3; fr=a[::step]
    keep=[0]
    for i in range(1,len(fr)):
        if np.abs(fr[i].astype(int)-fr[keep[-1]].astype(int)).mean()>0.6: keep.append(i)
    keep=keep[:66]; cols=22; rows=(len(keep)+cols-1)//cols
    sheet=Image.new('RGB',(cols*(W//2+3),rows*(H//2+14)),(40,40,40))
    from PIL import ImageDraw
    dr=ImageDraw.Draw(sheet)
    for j,i in enumerate(keep):
        x=(j%cols)*(W//2+3); y=(j//cols)*(H//2+14)
        sheet.paste(Image.fromarray(fr[i]).resize((W//2,H//2)),(x,y+12)); dr.text((x+2,y),'%.1f'%(i*step/30),fill=(255,255,255))
    p=f'{d}/{n}.jpg'; sheet.save(p,quality=60)
    b=base64.b64encode(open(p,'rb').read()).decode()
    print(f'=====IMG {n}=====')
    for k in range(0,len(b),4000): print(b[k:k+4000])
    print('=====END=====')
