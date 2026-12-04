"""線上週末頁的五張原稿，是風格的基準。用法：python3 examples.py <輸出資料夾>

這裡刻意保留原樣，輸出要跟 sitegen/static/weekend/*.svg 完全相同。
"""
import random
import sys
from pathlib import Path

import kit
from kit import INK, SK, cat, cloud, head, limb, lines, sweat, tree, who

out = Path(sys.argv[1])


def svg(name, sky, body):
    kit.svg(out / f"{name}.svg", sky, body)


# 1 大港墘: the toddler conquers the frame with a flag while dad hangs tangled upside down
svg("climb",("#b7e3ff","#eef9f3"),cloud(70,80)+cloud(640,90,.8)+'<path d="M0 270Q300 220 800 275V450H0Z" fill="#9ad28c"/>'+tree(60,280,1)+tree(745,285,1.05)
+'<path d="M200 400L400 96L600 400" fill="none" stroke="#e2574c" stroke-width="16" stroke-linejoin="round" stroke-linecap="round"/><g stroke="#f5d06b" stroke-width="7" fill="none"><path d="M360 160H440M320 220H480M280 282H520M240 344H560M400 100L310 400M400 100L490 400"/></g>'
+who(400,88,"#f27a9b","smug","M-13 -26L-30 -12L-14 -4M13 -26L34 -44","M-6 4V16M6 4V16","pig",1.0,body='<path d="M-12 -32Q-50 -10 -60 14L-8 2Z" fill="#e2574c"/>',front='<path d="M34 -86V-10" stroke="#7a5638" stroke-width="5"/><path d="M34 -86L76 -74L34 -60Z" fill="#ffd23f"/>')
+who(472,222,"#4a7fe0","panic","M-13 -26L-46 -38L-60 -64M13 -26L44 -30L58 -66","M-7 4L-24 -18L-6 -34M7 4L30 -12L18 -36".replace("-34","20").replace("-36","24"),"dad",1.25,rot=176)
+limb("M440 214Q470 236 505 212M446 240Q474 222 506 244",6,"#f5d06b")+sweat(540,262)+sweat(404,272)
+who(170,330,"#ffb03a","grin","M-12 -24L-4 -2M12 -24L26 -8","M-6 4L-14 22M6 4L16 22","bob",.95,front='<path d="M18 -14h34v-12h-34z" fill="#3a3f47"/><circle cx="35" cy="-20" r="5" fill="#9fd3ff"/>')
+limb("M196 284L206 272M206 298L222 292M188 274L190 260",4,"#fff")
+'<path d="M0 384Q400 355 800 384V450H0Z" fill="#efcf8e"/>'+cat(660,352,1))

# 2 舞蝶: dad buried in sand, cat asleep on the mound, toddler patting; swing kid loses a shoe
svg("sand",("#ffe2a8","#fff6df"),'<circle cx="96" cy="86" r="42" fill="#ffb547"/>'+cloud(600,70,.9)+'<path d="M0 250Q250 205 800 250V450H0Z" fill="#8cc98a"/>'+tree(735,262,.95)
+'<g stroke="#d9534f" stroke-width="13" stroke-linecap="round" fill="none"><path d="M60 330L104 90L148 330M372 330L330 90L288 330M104 90H330"/></g>'
+'<g stroke="#555" stroke-width="4"><path d="M170 94L118 250M214 94L166 262"/></g><path d="M110 250L174 266" stroke="#3a3f47" stroke-width="9" stroke-linecap="round"/>'
+who(146,248,"#4a7fe0","grin","M-12 -26L-10 -52M12 -26L38 -44","M-4 2L46 -10L78 -34M4 4L52 8L82 -12","kid",1.0,rot=-6)
+'<g transform="translate(424 140) rotate(35)"><path d="M-20 8H20Q22 -4 8 -5L-2 -16H-18Z" fill="#e2574c"/><rect x="-20" y="8" width="40" height="6" fill="#fff"/></g>'+limb("M392 168L374 184M402 178L388 196M386 154L366 164",4,"#fff")
+'<g transform="translate(30 -48)"><path d="M-40 345Q400 290 800 335V520H-40Z" fill="#efcf8e"/>'
+'<path d="M430 352Q470 258 570 262Q660 262 700 352Z" fill="#dfb468"/><path d="M470 330q20 -10 36 0M600 318q18 -8 34 2" stroke="#c99a4b" stroke-width="4" fill="none"/>'
+head(418,318,"meh","dad",-8,1.45)+'<path d="M400 336Q418 356 448 340L452 358H392Z" fill="#dfb468"/>'
+'<g transform="translate(700 346) rotate(8)"><ellipse cx="-4" cy="-16" rx="12" ry="20" fill="'+SK+'"/><ellipse cx="22" cy="-14" rx="12" ry="20" fill="'+SK+'"/><g fill="'+SK+'"><circle cx="-13" cy="-36" r="4"/><circle cx="-5" cy="-39" r="4"/><circle cx="3" cy="-38" r="4"/><circle cx="15" cy="-35" r="4"/><circle cx="23" cy="-37" r="4"/><circle cx="31" cy="-34" r="4"/></g></g>'
+cat(566,250,1.05)+'<g fill="#6b5a4a" font-family="sans-serif" font-weight="700"><text x="612" y="196" font-size="24">z</text><text x="634" y="172" font-size="32">z</text></g>'
+who(500,330,"#f27a9b","smug","M-12 -24L-34 -44M12 -24L20 0L4 4","M-6 4L-18 14M6 4L20 14","pig",.95,front='<path d="M-34 -44L-52 -62" stroke="#7a5638" stroke-width="5"/><path d="M-66 -70l18 -6l8 14l-14 10z" fill="#e2574c"/>')+'</g>')

# 3 景行: dad too wide for the slide, kids queueing behind, one pushes with both feet, cat glides past
svg("terrazzo",("#ffd0b5","#fff3e6"),'<circle cx="690" cy="84" r="42" fill="#ff9f5a"/>'+cloud(60,80,.9)+'<path d="M0 250Q350 200 800 255V450H0Z" fill="#86c490"/>'+tree(60,266,.95)+tree(745,266,.9)
+'<path d="M130 400V190Q130 160 170 160H310Q400 168 490 250T740 384V400Z" fill="#cfd2cd"/><path d="M310 160Q400 168 490 250T740 384" fill="none" stroke="#f4f5f1" stroke-width="20" stroke-linecap="round"/>'
+''.join(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>' for x,y,r,c in [(180,205,5,"#b76e5d"),(240,230,6,"#8c8f8d"),(300,210,5,"#6f7a76"),(360,240,6,"#b76e5d"),(420,270,5,"#8c8f8d"),(480,310,6,"#6f7a76"),(340,300,5,"#8c8f8d"),(540,345,5,"#b76e5d"),(250,300,5,"#6f7a76"),(600,370,5,"#8c8f8d")])
+who(180,150,"#ffb03a","meh","M-12 -24L6 -14L14 -22M12 -24L-4 -12","M-6 4V10M6 4V10","bob",.95,front='')
+who(246,150,"#2f9e7a","strain","M-12 -24L24 -26M12 -24L52 -20","M-6 4L-22 14M6 4L0 14","kid",1,rot=10)
+who(322,158,"#f27a9b","strain","M-12 -24L-22 -2M12 -24L46 -18","M-4 2L44 -6M4 4L50 10","pig",1,rot=4)
+who(420,206,"#4a7fe0","panic","M-20 -22L-44 4M20 -22L52 10","M-6 4L52 20M6 4L64 2","dad",1.5,rot=18,body='<ellipse cx="0" cy="-8" rx="32" ry="26" fill="#4a7fe0"/>')
+sweat(470,90)+sweat(380,104)+limb("M372 150L360 138M366 166L350 162",4,"#fff")
+'<g transform="rotate(28 620 300)">'+cat(620,298,1)+'</g>'+limb("M560 240L536 224M552 258L522 246M566 224L546 204",4,"#fff")
+'<path d="M0 396Q400 384 800 396V450H0Z" fill="#6fb37d"/>')

# 4 文山 (used only without the photo): everyone races down; dad's hat flies, a snail overtakes
svg("slide",("#8fd3f4","#e6f7ee"),'<circle cx="690" cy="80" r="42" fill="#ffd65c"/>'+cloud(90,80)+'<path d="M0 210Q180 110 360 190T800 250V450H0Z" fill="#5fb27c"/>'+tree(50,200,.7)+tree(700,260,.8)
+'<path d="M0 260Q220 130 430 250T800 350V450H0Z" fill="#8fcf86"/><path d="M190 195C300 190 250 300 390 290S500 390 720 385" fill="none" stroke="#b9854a" stroke-width="78" stroke-linecap="round"/><path d="M190 195C300 190 250 300 390 290S500 390 720 385" fill="none" stroke="#f3cf98" stroke-width="62" stroke-linecap="round"/>'
+who(210,196,"#f27a9b","grin","M-12 -24L-28 -14M12 -24L34 -30","M-4 2L40 0M4 4L44 14","pig",1)
+who(390,286,"#4a7fe0","panic","M-12 -24L-34 6M12 -24L38 4","M-6 4L48 14M6 4L56 0","dad",1.35,rot=12)
+'<g transform="translate(330 150) rotate(-24)"><path d="M-34 0H34" stroke="#c98a3a" stroke-width="9" stroke-linecap="round"/><path d="M-20 -2Q-18 -30 0 -30T20 -2Z" fill="#e0a54e"/></g>'+limb("M356 180L370 200M342 186L354 206",4,"#fff")
+'<g transform="translate(590 366)"><path d="M-40 6H36Q50 6 48 -16" fill="none" stroke="#d9b48a" stroke-width="16" stroke-linecap="round"/><circle cx="-6" cy="-18" r="26" fill="#a5623d"/><path d="M-6 -18m-14 0a14 14 0 1 1 14 14a8 8 0 1 1 4 -12" fill="none" stroke="#efcaa0" stroke-width="5"/><path d="M46 -20L40 -42M50 -20L58 -40" stroke="#d9b48a" stroke-width="5"/><circle cx="40" cy="-44" r="5"/><circle cx="58" cy="-42" r="5"/></g>'+limb("M526 356H500M530 372H494M524 340H506",5,"#fff"))

# 5 大福河馬: dad drenched with a blown-out umbrella; hippo in raincoat and kids bone dry
random.seed(4)
rain=''.join(f'M{x} {y}l-8 24' for x,y in ((random.randint(0,190),random.randint(130,390)) for _ in range(38)))+''.join(f'M{x} {y}l-8 24' for x,y in ((random.randint(735,800),random.randint(130,390)) for _ in range(12)))
hippo='''<g transform="translate(560 300)"><path d="M-46 60V30M-16 64V30M22 64V30M50 60V30" stroke="#7f87a6" stroke-width="24" stroke-linecap="round"/><ellipse cx="6" cy="10" rx="84" ry="54" fill="#8f97b8"/><path d="M-70 0Q-40 -56 20 -50Q84 -42 92 16Q60 40 6 40T-70 0Z" fill="#ffd23f"/><path d="M-20 -38Q-6 0 -10 38" stroke="#e0ae1c" stroke-width="5" fill="none"/><circle cx="-100" cy="-66" r="11" fill="#8f97b8"/><circle cx="-48" cy="-74" r="11" fill="#8f97b8"/><ellipse cx="-74" cy="-34" rx="46" ry="40" fill="#8f97b8"/><ellipse cx="-94" cy="-6" rx="54" ry="36" fill="#a3abca"/><path d="M-114 -78Q-74 -112 -36 -74Q-74 -86 -114 -78Z" fill="#ffd23f"/><circle cx="-112" cy="-22" r="5" fill="#5a607c"/><circle cx="-84" cy="-24" r="5" fill="#5a607c"/><path d="M-96 -52q7 -8 14 0M-64 -54q7 -8 14 0" stroke="#3a2a22" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M-130 2Q-96 22 -60 2" stroke="#5a607c" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M-110 12v10h9v-8M-90 14v10h9v-10" fill="#fff"/></g>'''
svg("bridge",("#7f9bb3","#c4d4dc"),cloud(40,180,.8,"#e7eef2")+'<path d="M0 300Q400 270 800 300V450H0Z" fill="#7fb08a"/>'
+'<rect y="30" width="800" height="24" fill="#a6b0b5"/><rect y="54" width="800" height="46" fill="#8b969c"/><path d="M0 100H800L770 122H180Z" fill="#6e797f"/><g fill="#9aa5ab"><path d="M206 122h54l-10 260h-36z"/><path d="M690 122h54l-10 260h-36z"/></g><path d="M210 366Q460 325 720 366L760 450H170Z" fill="#f0b65c"/>'
+f'<path d="{rain}" stroke="#eaf3f8" stroke-width="4" stroke-linecap="round" opacity=".85"/>'
+who(104,300,"#5b7fae","meh","M-12 -24L-18 2M12 -24L34 -48","M-6 4V36M6 4V36","dad",1.3,front='<path d="M34 -48V-104" stroke="#3a3f47" stroke-width="4"/><path d="M34 -86L2 -116L18 -114L34 -126L50 -114L68 -116Z" fill="#e2574c"/>')
+limb("M78 300q-4 14 0 18M132 296q4 14 0 18M100 196v14M86 206v12",4,"#5aa9e6")+'<ellipse cx="106" cy="352" rx="56" ry="9" fill="#a9c8da"/>'
+hippo+who(592,252,"#f27a9b","grin","M-12 -24L-30 -8M12 -24L30 -8","M-6 2L-26 20M6 2L26 20","pig",.95)
+who(340,338,"#ffb03a","smug","M-12 -24L-26 -10L-12 -2M12 -24L34 -30","M-6 4V26M6 4V26","kid",1.1,front='<path d="M28 -30h14l-3 -22h-8z" fill="#fff"/><circle cx="36" cy="-56" r="9" fill="#ff9ab0"/><circle cx="30" cy="-52" r="7" fill="#ffd0dc"/>'))
