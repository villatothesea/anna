/**
 * Lightweight, zero-dependency zh-CN (pinyin + case-insensitive Latin) comparator.
 *
 * - On runtimes with full ICU support (Bun, Chromium, Mobile WebView, Node), delegates directly to
 *   `String.prototype.localeCompare(b, "zh-CN", { sensitivity: "base" })`.
 * - On non-ICU runtimes (QuickJS / `nsh` Desktop), falls back to an O(1) 90-bucket pinyin lookup
 *   table over all 20,902 CJK Unified Ideographs (U+4E00..U+9FA5) with exact 23-initial boundaries
 *   and matching ICU `zh-CN` character class precedence (punctuation < digits < CJK pinyin < Latin A-Z).
 *
 * Intentionally self-contained (zero imports) for direct import across `@anna/shared`,
 * `packages/daemon`, `apps/desktop` (nsh/QuickJS), and `apps/mobile-demo`.
 */

const CJK_START = 0x4e00;
const CJK_END = 0x9fa5;

// 20,902-entry O(1) lookup table indexed by (codePoint - 0x4E00), values in ASCII 0x23..0x7E
// (excluding '\' and '`'), strictly monotonic across all 23 Mandarin pinyin initials + sub-syllables.
const CJK_ZH_PINYIN_BUCKETS =
  "s0EXam;iy_am?(vP7,,|ZVbbZ(r-0c+0ZJ0uJq(_:C8qY{?B59,*K||%i.j|CICW6ssRkCChOsszkx<4ItWUY<9++stqPCXrlm7C" +
  "m=b0b?R@CbN<NM|^pq6_R7dv-yY{:7MKtDINvzbb3,vGvw=XkCcd88qnqXq?giE.A;s*<QsnBgJnBrZ(vn.J1j]]??isa]I0xBW+" +
  "%yBB(]-5_M()}bey6mmh<g]X77(.Ks**_*sQO]4*rY{Vkk@@r5)]i5/4{XUv01ksoEs?#k?64oBV.5e{u>>v-w_j,*qYa*M)poj|" +
  "xmS(9RRn%oK{a[-&c@Vscsz0;N.|([&y-j/|}urfy;&havs6}8SgRm[uhXbE%U><Hm8r%4Q@R(?<>:[gA-sboahEz7Hs+F:ItbP{" +
  "ou#LQ3M0)+p8{s^-lc.MeAy)YF)SSBk<C+z},ZMCcgah(Rn'hvl-2Zo:FkDs6J}YIu>CY_Ud6lI6W%vXloov/*+zqJIHc@o6>DnU" +
  "@',45q$&vo&<*z(Cr-JiH)}89&fbbO/eD,oUe<sXf7CBd*B4zFD}DYRM|kMcI>0}&kDR)@yrz_ZSt*Yq^{,@?jv(^fiVq5ek2n*b" +
  "E/})g&n=ry,qu@ox-6&{}P?snp)1)yTgg&xLBj5*Gd{dl6w^JSwAN%/e;Bl_YD),_&nuredr4(@.xe9',S)I-ux}&d$,vy}a,C+_" +
  ";yZq/nL&VBJMNYmeu0|n_YCh}WlH*:JX*)j?(>,g.AC_5mC2AAgK(9mdmAQsB@YV5{#_sDS)t.CpF@,.A_x)'$^e+)HRBYOkSZR*" +
  "KIMG&v'x{cu;Z*JfjL,)]c>JMxSeqIR3kwxwo+yom:1E1Ph*313Bhcqqb~.X05Na0~BI>^iR[Jv%8Ll;H8f9o(XD/|5r@b?t?*CN" +
  "]RwN7])C)x9CN{N8oPP^tnEDSsOb9O{DwQFK6nP(0e75(=+D=GrIU6P0mKX@CdOgX9|cCJZ0K07@t-#J,Q|-c1BKKSl1?4445C,z" +
  "5Qz65W5E=E7/WYoFg$,?.;;x.0/]],5Zs?EY-,j?.o=iDIwKKx7,6,[0_PK{U'BBUI_'*C98/,GF13zc[_-EB:-:E1?fCLMxw-pF" +
  "HY_,9@-If5W*X,}7i(?1Z_1@?(qD>b@11k96bA8.E,,*hMIV_VFA9YD=x|JDVK:A:AAe>?AtA{)@QI|Iq[%8@kNKBFnz0|SB[as{" +
  "QIBHHDFrhnQFBK;bEB7(P+HuuPEpDZL(O+IEP0ppEkspjbHQMWb?ZA*[ntD4DgD.nNppMJ*][%awC%8kwjo77%-soUCf8W2U68.C" +
  "8&=&Rb4CsxAEAF<l[4:ZxF4<v:G>.:JJd1CDlV[sEq'R[bpXS_}ak>%bli=ni&}|n.NR.?(c(G'(yELuLl9knBBj$ZzNtia?[M+D" +
  "noB[k?2Zl_*j2gIy;Iqqqa/xUqZqz)NfIa<g}-5w)wmqJD_/,CB$:qcJ*HJqqwc8K^[[3I1m|_))))#.u)?uc4b9%4^bb|[b'olU" +
  "d?jd0^-F9CK9/FzAy%0Ee+buZWr;ce+I0?K<PoN+8pr};?0-gQ<IhnxmrM#NT>sD,Kht4&ZZB(5%152;gFcX<ztkk*Rpl,0j<<k7" +
  "qDM28O.O+k75A<+aRh6s.TI&w:jYk2bDUjRNK]u/{b{glsXW}9,jo;RlUsna<Q.[C;xh1WU&6r;x;;Cu6.{hE9E}(L0Secm>X32:" +
  "xlsK|POzr?{8cxn;>F=fm2po:qHs#Wag<o1i;xu0Un#8Fq.n&>R=oF15?SQu;wLWN8T+aIR};FnmH(yxJ%PKd6(;<8c8vq99&;d," +
  "s#@gmiIle}Z*kxq0X/ZNQ<0[HJdx=H_?}k5B<Xbic*3IY$xuSvfH_lh<#ySF||a/<K#)mhkj-_9XXf..r}&-,;qXy4JmV_Hxt9Uy" +
  "_|S:Mq/[*(0HnCe+f$C.EujR_vyHB<;0{)iSvtxrTP<w,>==l;?G{i_p=1SpJv_+Yq.U)IuxiPuU(GlvBLFx=fr<_oY_ud<n#dN)" +
  ";E._*^dh?UkYb8|BHjhc+;d~;dZS;z_R8R/#Yg&$$J}yQdde/XA+AEe_)@#nWL79n<>:Tmx*oW/NN<I17er&t_APn=N]}UHn?|*G" +
  "}nc;6JYl,*.<p2}4+>x,-.vh)ArlX;Jo/>tWDZpSLcqu.yT{BS>nX3xsbAw#upFvU/7<1.o_VVt}S/He>^;ms1V+@B;f*pO)fL>(" +
  "uSt=O<yIL;RnQrJLLQ.*WVn>Ql1Fq)u]0HenD,=>|Sn)I*)JtMRxdlx@x|HSRHLi>tZcS@>otRhh1EwCVw-<>w2:G-ggiM:[]K9:" +
  "e:gu:t>Wv;wM[vZ:,iw[FWwwqhhhhM>t=MMhqhgbWLFqxi7hk:Vs/XXz|.Xm_G*XSQ?@zz%psZOD^h4&&eE=}F&C/B?F/B@eI%k5" +
  "|W%eG[ezh7W09ReVCr5$LZQE8p%/*K|6<z,HLLL$.UQo0?<M-+I7t<1y6:r11:)rt48w0nFab2(0<qF.E.E;R#omw%6%st;o,Z8#" +
  "&4[uD@/NHD+_ByKK(+=(bp:CrS/v(q[dVZiDMzFe0.e$),&Ez1szsU?|X_DRFEeGR@1B7v2U9hI4qYG$a1Rg+t>&J:0|<%%v/NB^" +
  "28E}v=2rq%?O*1ht5{BB<7,@WIn=I1ip??Fue+uEddbPej+he[{J{%_x1fkzp8z#8qEfwjnL;H*V&*MLTYOQ|ccL+N'C)c{yEu0*" +
  "zl:YB/aQ-qexYYJj|Yxo__%WF04[Q11}/b11e/Q5=e.s|A$Y?YFtV'0ArupeHD=.]Ypml<#q/;^BIGLqej=LL^JK])pqI%ib]_||" +
  "asNE||<<Gs<pGbN}bsz9,A5&y'd[K6-monRmGliwNd11rZi88XOOt>*.xfe59rr;7bfegq&sF@1=Gw@%3J=/qUDXR5n5/[G}=XEx" +
  "&sAfx&l>40p&0$aj;$k$AJ1wAb5>'M1SS0RX@eCS);m4?c^4i<|6N.]5Cq;j{U1?F{rBwP5+w|SqRo5&vh5w4kv:1%R{|y.Rwgmz" +
  "2OQX&aZ2;o4zP%Q5K}}b]_rNB9coj|C_W]r0Ab?7n=DA8H@@sSz??m<:DFqQKU2vq)atb:[|ci<hLq]AMWmaI+nN5dOjE,,gSoRv" +
  "RWRDaz;/|2WhmPkqk#qvcvhImC[|Xm|0*L#22LP-WCW)Ki'ncX>4k^e44BfR[C>BX0o=iH&t{,6CM$HGtqCJ/m==t)ag.rkR^@gp" +
  "vi/^O.^Z>kY,P6B1s{O=P#tpBiOwzZbnhJN]cVjh-<$B%og:,rVlwu]^+KOU$N8GZ@_ywB]Qt?dSmfUHR%#VWtVvIpNsyEuRI/:q" +
  "B|*x;RHQy==$RYNW9kYhyPmmQJJ=:/zos=lG]lq)AO44mt>A6b'adYJ=oS0t)#SSNg+B-vW^^RqeuYSwuP&QaoR1LwHrcKASHmuc" +
  ">[PIMq{H}BDDFwN}-d6&|noOce%?9Spu|;MdRP-Xc)q|R6}Ip(^RSSuMPS^e:yZvb#gdi^r<sC|P|.<}9{0is%bb+aEpbv=sgbm8" +
  "+[8nxx%;qn@a*]=PFF'd)x?w?tPFZ<yA6S(=OZ;vbSBS{v%FSZQ)D9Z<kJbSyajnF>JD=ts%Z+%5-1cp/M1bW5|5aEAA|j}pc1/n" +
  "Ba3337@b*aaQ7*KmmGiiuKKrNiii7r1G{C797h77bt+ERBjSCV)l&CBf[fBk0bbW?nznRyljN2LWf5cnhMMl)MDnDDJDcl*hR_hm" +
  "I2>>LsX]k;av,dX]w%r$qkB2?X5iX)YX)B[7m$H/%}}rC7E8pWIg[q6o@KhV$.Gw[=WP$gK+W0;GoNgps';%M26p0L337[0sQb#i" +
  "=zPK?givXlIrAzMA22vn(Y[55RIum]/a+g8D7mtkHEHHm[F++eK=CHXPGG}9-qq7MMID1z:t0;zjnVqcB&}F0y9t|x=vir5[rfs{" +
  "bxr2|EMqO;??=gbOYkv}HEqqj})d]EZvXLh1lj).]BEKkcY|i&/-YuS-?b^d}AJE*0)0gLyyy$)[Y-}//lvULn)(ZAqHyKJJB/1}" +
  "A:rArDatpRsssSm?nEl/$}is^/KBvwt^BJ:LL/^lC)uGqiR[*-M//SqqqGq,F,{=Bp**K8}YC8CkWW)[[?sc%zynsBpD%pB6x&b(" +
  "0c4Sb5Uzl=.iye.QUUg(Jz{(z/QssWXD^c.ycYyb[l%.:+Wy_i.i*_Xx:O1<zoPik6t%W08U>fP@f>{_NQ':xQ%yC*6{<4,''yPY" +
  ")5O%+P,BmH7WR@((o7r=uu?:Vgx:|QZ&Z1,:q%BoLk|Ft/U0qP8-6gU4nszgzo1}ng:FNgu((+H&?#cEuhccZvvPd)m5C2jL_JHd" +
  "{(ZCCB$GLtK.Mt,)hcoP*k5:FF'YnKKJL@umguIgtpqg/U@>R>8SE'sXS5Cqsx'ss3_b3bb80t=6<kh+A%a/yDf6/Om<*SCzsP[i" +
  "a^pC0yAYU.Y&&a.@884&F@'n.:A<O:iD??:.LLh>{>>ssssww_ojgqqv+)'0'UuVyu++|h?U{si*&/K6iz-iC.lp<r=M<i+zoCg-" +
  "{H-/Ul0?*{-{HvnBAb@'=6pjUrilzWf/zz'/+*A>A>OLm&[oo&sI]/07?]]*eff7Xb-ziNl4tfPj{+k?kl@ui-cFv'zX-*ehYS>o" +
  "SFmoE<E5=edkT*,Cs%*PU}xrD%SRzU(g==D.Jc+/.sgu5?UowR96l&uZp-(=o,&cleu}1QzsbRpblH<FQznJg=0;F:<lAcc<Zr>>" +
  "+@so9K>}o+aS<3E0f8[lXwUF/>2ngqE)RwNuuwVGYwvhBlyKf;;Zf(sY>l&Ns<d[+GkkuIJ=-swISR2[pXkP-4&/-*OJ?99o/XFf" +
  "MlE:RZ+1:yBiwB?Hv>;[effSi,<>l*oi>2d}@u0D)+/&Z).91Rwn|0=,Z]o)'P}fY+&pi8Yjvv&p=P&tPuE.t2*OXFv#ZqS7w}_I" +
  "5tGG[8wddXrd>?9D,RnEzu)pa(Ewl>urJ_ft-pYe=waQ8a-VQQ:+)))-Qfyg$cN9[xC>EJTdZtMajhNYauZE/zLDXXvWJ-u+{g*X" +
  "[V&'ZAx+JWG>Y+ttll.e111dD)n45HH+;XmQCKk)D-meaVt,mR.eCc;Ajp0ZZD)Fnu$OtK_D=OH#KqGm+vt.O#O1XQHO+{SSqr({" +
  "GGu6LP+>*OH=p]*@D=atJRPeD77|7wk@oc]l+kB7@Y>Yy0X@0x@?zE?G7/yY8@Bv@qM<yll,.[===2bfN=I4d'0Cass_=4qbb)xZ" +
  "IW%.]4^xhy0EvF;a)h9Fk/Xz]GO_rS%*]lY%@v6$lVzz2/y+?qF'*Cj<wD%Z.zwiRsb|Wg0EyW6U%$xhFMYw=%(zUR(Verzxr%;R" +
  "r/+V@QO*q+[P,@6x|.)QRH6U%UKR9YDe%hh$C|Uy%%/RDGL@XuHS(xX<GbBzS88[c-xEsn)>W|bR%+9zG11zZ$Sz8AF0RgKxM0hD" +
  "KCzMqkenR.Az?>mv#hS-(8fz+__FOSCU@sg_^in)5AkDCgG>h|WM%;aSDxcrD(i(}ryMdhHd%@=/jiZVaKPO6%D/k#Dw}*,Bg&RS" +
  "^}kXm+/_MZ71b0W/y>?fXXUbYKrqDzJ9s>qzM)e*(AfFhq-{CgYF%UAL9QB{.O)_9VwS@zC@vqGR<^Vi_}pPfS)b}zspu'r=qx$o" +
  "qkE,?fHH*ECChB>8+n0nwYr)x&ri&HjZ)8L}8A8Z][+,ydd(,]%-_Er/zSH@d[7mc_BP2,S_exeU%.Jf<{h=YjYfy2nS[)y8k3aE" +
  "ab%r(de_*dC+,9(5c/XdyJ++9MML}7=x,f=-RQA:uz${SN*F,ahAQQy)F'Ar9YK?tDWWH1m^:xtm++_R<c;:.}SKz>|A?)..*(*D" +
  "6J&6Y(-||jWZ1S=nLA-e;Yk@7uIRLa|xW,?._)ZZ=BZF.nEV($Ds3OdO?e|/oH)Cr^ssRkB(S8{{GQAnKe%dLM]fUrI)cxSmD>JH" +
  "=uLLYYxYHmuO])k-naMDP+xMe}J/h.ADHJRz::XpWWbEu7s87%4zW/FPk9;)nP,8/pAP*Ca1v+$%pA1JS&*/1t7_Eq1?gn1ACrmP" +
  "c#Y#z/z6cJ[osAaA|tJ'InnjpXXy'DyH4%%HvHj0aK@<n@vyAkg1B+t6Yy[|y1-co||ZK|,1|4*;vbUuOUXyNMUVK54pBBR}ysKa" +
  "AvsX{4V4yFdvk???>].Czxngpo7H7;e/o*bGrbiPPh,kw&$x%BGa=4;:*pQ>5Z<sloqx4eaDrx(oupWzK,;O}Q'o>y}bbv40NR*j" +
  "0#(${LmGg*b>>pGoABzBag<q7n_nrw>;;DimG{l+b(yyki>;*if|}{WCl_RlZXB:zt{$iKJ*inx4p8smw>oQGrucjcZOR@S$r,rd" +
  "WQAE7k*X;qJ#??Oxn;QQ-Ry>&;p,JmeCWKhlt?>.ssJegn5ay;tnoaA&Cq#s^cOprWJ*G0Kr>Ll^LRMM_eq{ww[r8r<;b))aN))f" +
  "})p>tZ5Vwu^U56K4[fSgczHH}Q=ih*?Xt}igHHOLQ/jQ&xccQ{]%W11/I:?C&o+-_^x[Xv7k)_p4k}Io)-]'h/yN+s781IXc7gBP" +
  "iHCNrNPcw;4&B07rm,,Ub=o,|,c%c?kB8?NV&i$45s6Rl=q0ozrK^2Oy:z-w=abx/IL@+cY5ynmFWelz9n@@8%QsrrbS&hsK(RH;" +
  "%4{.-r5%Q7X]^Nacylva:hxRSu/zx).9(C$6@%1ER|&L)_c|Ub9xr*CbzLOI]xx'yzL0LaIHucpcXyXIsnzI_9E&]n%](|+s-o{@" +
  "}33u48EHyKtr;8sb8xM6B<:f:iG^$#Ds|FzZg__=BCp1|vx~tBLyq]y.XY=:A|pd_y&gGCW&6^gDlHL5XjD7dJZguO%LU|/phx$9" +
  "&/;}z]&8@=iS@g?nM>a*5cOkII1ZudCfnG|b)4jCI'm5f{HJ@|KIX(M-YPXX):)/4U%&>}+x?JUvv9D0e7i/-4*yXwqv[t_],IX|" +
  "6EH}}y955aZRi:M;Bs+CC+}JYz|qC&A||'U0,*O=@:l1Y/:/Mz[Q68V_sh_1r6ji1@}@salqq,@,v;xkV&r>o^rHq&>GBGc5nh{A" +
  "QO,=<JIgRvuOdppryV0?Bs,1v}iOf?BEZu^=LI[mWb7eHjv*MCa,&n@ty6SPH]9ACerz%_w}Qd@rB>74yYNdwn]bz-jgK]e[ycbe" +
  "El9X77dUf8,/S?c8,Y)Y=Op77|hYr/@E}/L'{_l?J>uY:77h=X_-Vu<A==:St7E::)NB/|IH*-IoZc4g9xdILJPL*dE,e'MCyxby" +
  "NQSrgV|_l[<@-?qYpu3pzY}-Wc=Gz}wal,047QkY]KLYm^4yhJwc1+eOC+dDD0>?SnhS^{gx5Z]<Y9LI7,lb}_?0BLA,webAeKSt" +
  "l>_}p+7C}tZWqI5>.@d(W+,|:?B@Zy@Y/s'daKJ)OtfePXh'>@YRSs7EtSZqXPy:,?GW/,8Pu{>YII_LJ-MP>TM{71wJ5|dJA,Z{" +
  "LqJ{*B3d=SvLHAm:CnKu@tuumS(*HCcai-[[)CwMJ-M.DqHH{II%RwK:Y-=ovsXTo*,XEsDlo;vGHFcl#XXo+ZFEFE,_9tonvYns" +
  "8keBT<f=oUln,aa;,t3v,=zz-(kX((iDY+_+_{ddJxvJ:.2c@yQQrQ-rfa.appb)DVX[dZwJt5zr)>.?0zwj,(fBat0C>-t.1AJ(" +
  "1@@bT1|tZs_YEnp0>>9Y?tT>1snk9QOO#B1v&&&VV&)N;)VK@y_Qhp3]mCQ;[1_eUC1-&__O_bbh;Ae_MQNg^*WMy_yOL[0b/PDN" +
  "XWRX/m,5rR(6a0ZXtl;r#qEZq0.MZrwwccz(u.cIRh4CgzZ'xP->0;)|,i4.lhNZX_W;Xkkpc^8A+khCezzXP9iCC^D<e[?''7j{" +
  "4oD<SX5ooZskww;qa*.u1=>XQSO.PP+U&_zUU|x8KOx5TIM)5i=QOcCxhhh;IPs44ufzy9yqcGCCnZs@{[W>P&x{Iu9<74Nc<W-4" +
  "zdS*KU(XcRC_|aIpD6UPer?u9&pLL.MnWxBtUBr>>x+ti<@rKc?3o6_XztklE{AMM$0fQIsP[BWjnn<odFfZD3{^Wpoz:=Q>hXUk" +
  "[Ks@CYAAyb|)4>?K*><SpBKZjyD;%N|ul(1=<sWuH;H;I86kJ,5svgH;B@+COd*UmahGWS;BnaRgunmg2dhD)fIccIcf1HHJikw=" +
  "/<^Ay_69obcq,yrFk;h0;kCaJ>e|0Z/D|lnX9:qKe{V;*bX4zLRCf-IyU4cfV.vRvL7PCKMt-[=vSa',<wH>ZqYfPzt(&wj^4ZwE" +
  "?aw_L}1sAPUlvwaa^=|@Sv[g[14x(kk/ij^n)j;7q<pPENtqu<PbOx>R:+2UOJXXOf-i)hP>Qo?U@@<5mttybB*=ev&PbgauC0hA" +
  "A[qeL>wR%u[|J)m,S|ibNuHG5ApLi7(uWBqewdwJrO|+Fe.hK8_QybtMNWiJxkljYxbd#Zdwot]>ddReb^#U,,Uj)P8/;>l|/{o6" +
  "B=8}ffd&A>:t7L{qaNu,MHMr'evo=&'{AFaa/P$L<<u*4u:NZvW?q*Xl?MLLB:-Lz7YIq)A-,hTfrlPeQa;JHh+75psN}NEMUcyy" +
  "+p=>AqcJ-frA-u<oc9un}GpJ{iVvAW.>BkU?UidYYlMlp1=Q^dJz-tyi_e*pGrah{_<'_))cgWKi__+C+=AH*7-<ccV;wL<6;;mA" +
  "_lwLHSvKPx.=xnvIbpKi}u>)J0s$=z)N..tdVDeZ?|JS:B5_?d>,ec0_|H'JPbcPSuuOBX'@;^-kftt1->ZHD#W|i'9Yu'G5)OAj" +
  "MxMJurLc{u1i>nUa')QL@W_+9(>mLZ;u^JCnudjo=p{LH14<HcKuO@JAu5Kt@w).]@H4cw|5aIH-[uY49Dr;u_xMrIPae.A*u;%{" +
  "HHRiMpmr7rw>'P:/>nn><Kx|Cxn+|xx)rX{5SCjWsL,VEUqEUQ*K[E1:oz::jY'.lz{Ey6%nnK|pDeUCUee(rg_|x/jbJ+={<cHg" +
  "Ap<[K=roomtk{rbigPxE<Hm{pzWq>:*>ED4ar>~fB]Kl6CnWg|gi;UHqp5+]<lb<pFDnlq;|D/n?kqM;q=OCf&5KG>hl-k<*6kA-" +
  "5WZ^lZo*qqtDv7]Vo7a*aoS8j*<G{1l>5Jpo=A@&t|jh_lSS)qCCvO_jxBZ^O=pyi4[drK|Bx9%<wRbJ'8he*_3(>nlklw;<lwoR" +
  "_ZrpPJuk]8qYKl''-M@ctLVdtfD}w=s{$jL;T]CNGa-x@llltn+=*se]qpYD/1aA5cJvKga54qpHOftCOCAuvtpHex)dl[}J>{nK" +
  "itny>.SH^m<pB,/r<H'^JQ&^MH$pGcKJLDKrloLs)]wH-D+9D*PfH{HK-wyyUzU*w#j;DD6r%0rr}c3U,Ex0YuYV%U*@U1,vx'0%" +
  "(,uu1q+SSWCQeQH]N4NQ7kq8&c@9v8aQ/X[[}flNFXk9lIIW?7z&[,1D@@5VECE,l&MBN_jN1gYAlJ1KUV(l+iG+[[%4Z?)|$7|:" +
  "NuE(<qt=|wFS/F{Q&VCsaUlh<K4VRru8pC.(FmS=<A;y?p_e]bgH1lbFzvdv&NlDImtdH&zq_I;mBU4n%XR'tHK@YGq:}O*s{zqO" +
  ")-aK/M<}:j5kwo{Nj,mhqRn@<'uuO)rd(Q=wdNw.vb;Yty);NCAQy)$$;-&D''=WKpgrJcnb1A8D1>FmnempS'>SOKR:bLemO]=R" +
  "MmXDpP|MLvdiZ70I%?</,7CvXvrN<k5jBq''%wDODi@O.Wj=mYK.s#W06pl(-8@aW-E]aas}@P_L&yyD4LBAAI:m{8qoroMd{Ztp" +
  "%3nrm<:+p%UH.t>j2+/kk+DO&gm,;pq[pHIo6KqlKIBJdd5i0Wy_PvC*HPbif,}&*<X2G*X&iM-9q0&KZVU[|Z4BZ1B>vOO,pfo." +
  "^P@j^=n,@|*J[m1wqR<tv=^_Kb]drjkzBuNfKeJH:gY-Dyr#'b*G|-Bs--XICd[p$JOytsujMk/oxp[.KJZd=:WC4BL?>C#')[x." +
  "A:e>=_df,vBL'cj}Hl}p^k7I1J{^IxZf:dHLLJxHuPmZ9/x=9(0(=zV%]Jh~mX%U4.kT~~h<KsW-%D*+~.O(|W'{y~-tXmL/TO|&" +
  "KxkV.kuq7.aff;*aZa**^adaucL6u&5Sfu@ax06R0Wg=gzxO&&LpK*Qw468fBB[j6fQ1UAh.RK&z,QQ)f7&.{MXMUs4=avQDsKa0" +
  "+=.|?iA+*hI?)L0hKAA,V00VB.bb{sRR0&AJ78C{m_oSIr*u%BDXl-&sI},5|UV7E,pz.z4zfC?5C_@px(SzuC[fgsAj>er+{<qO" +
  "1CnggNVnd6J{-1k_Hb=mt&y9e5NK+?f#+&&P912jv-q{-.a{+v<5Hr*hv:j=F@ttL_D+l9tj?,%>L)bS/.'ey'a-Mt}+yyd_[0LL" +
  "QZtu=6JLYLHm5.t<#%m9:SvituVIJc.K0KH'@+rpBzOJ>H?/put[ue/MMM((:%4/4%%'?xxN/UA=:-K7Q?AV7#2;;&i+Yl#n;>;x" +
  "-;nsW;A#o>JV<AV7U{D[-[x9DD{x9y1PXuv&y{U;u;s(i;$yq@;vG47/U6[b/MyOIBp@U9#Lo{.#9JQ07oNizXwfm1olU51PQabw" +
  "PU4P.ONEmFbrzra>.zGCasbOQ|yyPbw0R}}*xp(PLdgO0/RQp+GDQzgrqQ{QyzOda;=/+-D2NmlGH@_f:iIbZKqBzIHdDcd1'VQ>" +
  "RMtB){v>Nmo>:x,@O1<pgG7^Op4kP,GOkF.*EdlZQQN5xyt0FQc-L+NV+:Oi^WlYW|/acK*mEspgQK:As#>y@9y[O,_Spr>OPWPI" +
  "GDpP>LOL9Nl,fE|NBBvcxDbsaz<auC{A-1#Axw%b0X?}7kyF7l4G.N_.DI5P2=EzXEB'2qVyqd|*1hqB54QxCvEhh/yy26Q|H'SW" +
  "UKUIW(Wax#ILguIG,F[{F:2RXL>#8toq0UlH<cmYZjYsFn[*H<vnmNMu**kKuN[q_Gv+=L*@Sc|FVq|F+X}ZKD(0>0@<M#d[I&t1" +
  "kXMi/R&X*^q00{hBt'F'jcz1m.fRV@/e)fX15p[[N8Sd2-Lce%=Vj_I-fmlJUiw1yEH|r:|)X$ULLE,*tI'XQX-}Z,M?aH[x/AlK" +
  "0e=UxY/JAAlyY1@v|;FxIB,s[.sAVVvW3#E@v^OU-(rN)mGII{JJ4[UuJLLQ(c9H)qbbI]awcXeNnrmXXz&1{]sbvzg66P}zdO}[" +
  "=|ad-)OMvnkgV|:mz?7y7cBa7G//>fX99}KM(B/zM)&y>ult}>y6wkmrzsOc/&|zu?7ecNe6pXvl?c).:dISO/J]wfxI^vvInZ;g" +
  "oc]g})7sm(RZZ{5;wEPzB&zvPF%VRIu}V(KQ+RZr}zzcD}>?*g{>;t|{A]1s{>S6l7H6pcMG7Bf+hacqMM9}]|%%?z{GIVE(+}vd" +
  "Mmsl'?6VSB{}o+/jm}v?pz{/@?779]d^?EQ)O{?Md?ujZ_<t=Z?dnWA|g}MdS_>]SvW@hj+>GM'_]|I-phCZlZFvaCr,|gHZyr'%" +
  "r(h{AY0k:r{,rgA,Cn+F-k.FE|od9G1|tkhqvDZrrg*vf0DKlkG,yFFL+-Jx-YZ1xLZI,b6X,<X;a5cP[y|KL(CCy%cD<gdC0tcC" +
  "[BW1I|)/-iCEC{{IUv+7N{i1?A%d?Zydq|w=;n)&&@s0_a./{R+9JZP%gc6)&4.}/KxS684@74bNWf@ZLP'M:[+trm&ZG/nB[d^4" +
  "F|g?.;){FH&_.z)6whUIHC9@;gm{+db|}nag)q7F7+F7wTYn@WH}&''8e9v@/9+zZ_{M(?KdD6x9FYYD,9w)}(xZhM.n^Ap'dmmW" +
  "zo<s|w,Mk0c?B=oO4,|V5{=Z<ZPY9GbLw;ew+74^z8SYn-LV1J'|,_+|YLH@(I>'/-qV)|VV0vPhx_:s=*F-Wx?:dL)MSd-0dI1|" +
  "n(P_.J.06@QG.A/=dHxnMbxXUXU7DMMq(._|8YJ({HbHGvw;zefS,?sXf|{4d{Y|fML@huwHLZJHYw{[J'1}IcMuw|wP/4ayaS;I" +
  "m}R-yXy&%k_E^5&-tyPe=%J7DWQ-y{+dgJld<g|)w{K|%H53[;Jm6J)BIwMCX-%yK}B:=__e'^P<o}<Ax-In6S&9o7e[@)|eO_5x" +
  "EAQ__SlJAF(=c}mShSJ}/SgHPcCl8zCu?){pw<v;i]jjZR|gS5?b,Vz_<z?5w].Bd4d-Cx%B5{X}+<xIl6na(|[K|a7r6hz.,b{m" +
  "}C%[Qc}GB];nB{+9%DG<-=8fBFA[7Mp&m680]gtInDp70gcAn>Dz@D+PzM+[b%gn=Z8ofgn<l6gd1G6B=zqC5?p]}*1JMJ+[aXX|" +
  "XiYmbiZfi7i&|):-MLXy',KPXZf}:}l}oJB4^Pv}4MptaXpm@Fm^P?1+/PPwn%cZ'=8-Pj6jg8PnJ}'wtf9{w+).mw}oai8puBt|" +
  "R%9U{@-[cwm-l]f6w*7^<xfmdz}f>)'5-Idql}IDYNzMQVJOp}?_d4M&s_QrY>m@_o]pdYx}za_Kv4J,}A]*^o>=}lYw.a>l_@A=" +
  "x-oA'.tSdt_o@(YHWp}XVrQIn}GupIm*AL*u)]m}}MI/HIJcCv<{m;w?iG?]jw<,V_7R]}M5zj4|zSbm7n6J}alz{{%6,asB.%]B" +
  "F]0;>8pAMDAg8nDoldf?f?pKtpX4,a:aiPb&+fL[}yiM||Fm@PHfP?w>c11'm8|=/M'PwB6^z5-7)It@'VNIudQ_nJ_xAYY=A}5n" +
  "75[5X(Wny7uuZm9}e+XkuIeL9ii7i;MM6a49|CN9P7%9fD6aqy}9|v{$4HccVNL%4I*j'@x+L?DPyMV??MrPY.Oruu5%7r9Yx7Ks" +
  "|/oYsm][[Y=dmtrYYv8Bewl4_5_JI8SY*v8s+j5<++-6m&sHsVKL{[lnnllEY>>n_<A/-4/_+|@p+V}i><;<;$VtJ<$KUZ$4t>p/" +
  "rHHENyX888003c^RR1Ig}8*;w%Vsc[@D>,HM?eTLSAUxL?I>uQ=3s0r.dZw+..<8zUS.z*KzuhJLzSg3qg:pJ;bKWBD&/:jpW-0R" +
  "gC-GJG-JkGJJ-$adgGSz.SZRggLvvycdtdcyy^sI?ZF)8(==+]n^{w17]7)k*9z;545UU@4|uR$F]8vjrXVYll4FCea{ynaj{0.4" +
  "%([f&9e}4zRW}6Uym}U@bz%Q[<E+torL0ELCSqUFs:;80+Aoo3$<VR}:+gz-On-nNN?nSF_xXRPSMi(jioACu<-K_gO,aY/D-ooh" +
  "U+RW1hSRV9MJJy-BJcV'MVIG,.fRBRHrq]a,66C4Yi0V:}0kOR|+-MT/#oRccRw{^2_hrAjAv@1'*6mRPhfh%YMhbed|8t(J?Vn7" +
  "M(T*M:U,'A6eQl|MAuM{p-KgVR,J-:nf4zAa<-^md5u_|.FShJ'uD,tDHJ_h9X-(pRkxm'oFHqL>xM[xMRx*Xk:xK:}AS,?7,PSz" +
  "z8A0zoezCmv)rv+llCvvoCCoaaaCbebbfeWW9=g,cmk{/,_s4Ue4%,;4%&L{A)K{x1(m8,mLZUlF6x5IavHgvj(OSC=bF'Q0/%)t" +
  "d))L.pr+/.YLs?A>OXLL*c8J@@_q6Wrr))sIgA#RgABUis)PP7Xvvao1=XN}>dzm&6hjkzX_jY]6FBLo?ZXq5%^o?==4kD8zwZ$," +
  "Nq4];-tu'sZjIV2m*)|dfw]Kea/PZIuEQ&%8PssDW^FSR((_orm&<tx0C0S7<WO6a9&j6|N4@NN%-Q|/+?BL-SwpuZ8QI]t8Y)*v" +
  ";}Kk?:-@-8:N)AA6v{|A>t)4]^+Ng{X{p=5[7.Bo,)B3$Y+]@f=WIBHc|.@]&)Y>?.}]>oMupBdtN<{r1jI15]t;&(w/hdd+*k'l" +
  "8IW|QI|}hZ_d*UCOOoB*aDqgu-9;u-@idSamH62QjBRQEHJbkhm>uut8,NN-iB/[0@}9HMCjDSG;Wx7:6M*+c,yO)%Ih(;%ZDlZ/" +
  "AW.BYe8=9K4Z#i&{q}@Kebf/<X;-f,&*=5HXOWj._=qsgXi)RzhCgM&sU(U0uuun_ZEnivv6JppR)k,nv'O#2MuGGAP}}}%^lr#[" +
  "@6MBU5<<<qg||m]8XZP=aW70{Aj(iU?<x@1rD-[iyGg>lbXH}rwOwc/|9]p*EG=ALjUvdtb,bwzH^OJ[dwJCl%,ohK>/Y}W-w,vF" +
  "UWWRcl5wz@?^)3O;dzQdpKl9H]k7-beM^dp&r:'}:}g)UH.?IaHvKuQ0gNg,V#J-lWZB,Bih)vt}K'Lp(yIYNqK?W:;/dMaa/PpN" +
  "(/-yapj<$PL-{)WAP-S>DtARbt:*=_FYNxxY0JKF#'Ij?Yb(OT*/pA^^IvY,=@Nw%u[M]>3f4D}4^5Gc^qo6D.k0cnlLjaX@wdKv" +
  "mk?<cSIpw$l;%;#i>>?-miPtIA)aYJEw.fep'ydm40n9ncA;<_opr%dcp1WjS,N^Ve@x*z3Ru7-nX4@pG?'0PHB)PZZmKTmdMtpn" +
  "ItHIA/z&frQ='4dehZYjL>T7w%Jc,#KxpZH>hk^^X<LdhOwWvp@CpQZdCVS(]tmvCJJtYuLg=wK[r4O;GH@.NII>5zjGy=I@PI=M" +
  "?GM@_fI[ntMO'<<LSMcnY,<o-6ooL<v;AD:&qyyG'lc+Z0?Z0blDyav;}<>O8dl)bsNn42%+Xjj^%VwwDXgtX)wD>ZX{q;Qi55;8" +
  "x6]B6+0%mR.ZuyW+v;;DJ6]x8VVm|0'(9y[agK9.9uJ*[Q8->>N6rhK{smGAJtWX;asiQZZ:Z{NHy@RcXoB[au@h*&2;cp5aa6my" +
  "k6IH',wuB.qg0h>kzc4CPXXvDHOYclMJ0gfG;;v%4Vi1twd[Y^RZjJ:i03%/i)ru:)0HEBngOoPvBbp=q'^i6wOj6^nu[Nlub+e{" +
  "}f6wGOH1<Z0Jkw[RL,^uA%HUcl-lwjJd%^^?ko;Zs&=es1R;<:NQtjuf{)_XNgab)+/$Mj{e*V[VvAMLZ{tAcjniyyNN:LNl-INn" +
  "*yNnQ}cZfzVVA['KU:l?|=4HDD>t)AaRnk+pc,+.IoasC.)X-naMZu)JxpJ{xnNoX^@O;^>|BW;P4IBHQI,JZSL1n{LIL5rVR9Du" +
  "cl)[[1)N[B||p=SUSo{N3EPloqEw[KpcmgnBmq<j/+j/|<[ss(7v')s_*5:5cBR{.s{{Bzn]z]ZBDwO)$S>]@hK.%Ur}&aeD<poz" +
  "sU(/h6:{{]UsNhR8py[&vlO((6++F]AXA(B38^{:t)KEo|.oGFSc@G+IDaW8tvzK[[?t(|c_[IJJF@5)'GfwK+*+1'JaUU4wM:q1" +
  "f{CsX:9FXff6+n'0G1oo<w%%6vhq>&,MU.we8.=^w^RCd%h+_SuBY=FJHIybMt0nmj')?Y_%m'6@|@-?.x4(no']NH$x:)dS)J'B" +
  ".ce'H6^z1chb%n(*HLlmHy.Cxb@UtHqllr5e656%;??@9'q:DVNPPPbc)MDPgJr{Dl_ilgvH31ZU@Qu9[yB9/AM[@iD[MHa/9@9q" +
  ":Pb)HD?l/fv8B[AZB-D{*?9.}/a=[8bB:8,B>[odR?M{x'o<a8{p,lsJDlrlqq06ZZA<?4p0<)foBs]pt_Xh?pt25qrdatoDnR*u" +
  "zo4o*aq_|ossd+;a;pz|z8}}y96@0K/rJRU{7tDryss[yW&o[%.}f|-yuopt>;b)nb<)8:[>B=7nia{gOyQ2>qo93(gsI{FFkvf?" +
  "{]-H2F3bg.&)vFYZc#vn+Bmkk7d(>Cczc1=*cBF[-ndim4+etRt0V|**|?Xe|jCZ0zx}Y|JA,;Ma'=Vv0oVbpb>=3{/n6WgAXv}|" +
  "l>t#mR*5{rq=p8SXQsjof{a@WG>>8uOnPlY*pfd%+YbAwn<frrLv'-ZIQQayQ@xBJL)T:l|$$Bys<AN*;=*ox_lx1zRH2uD?}A(>" +
  "|kxxbZexWapxe.dm?ACyRs#yV>=tta]SY1e={;#uAv@>1ypxIaj*Js'yr3,j,r*]tH*nS=xt.yr1q?06]?B<f]_Xhpsp?]A>TCqR" +
  "o2Mod5a4Dz9;W}boxdz/{-[y&ssFIb9bB>+{a=.8[:psz7n)>o{BkvYk7v>Fcd3Z{}S1|4Ejvaa0*J|deasQ*0>Anprj2vp)|#q/" +
  "OVoQ.dnr%bYPBNy@QexYHWDqYy*9X<l?<;<ll>K;1L0AX+I/i&cm5{{rrb,>hshs@%<2,n=@F7D6l';v{@5l(j='/}5tz%)$VRV8" +
  "Rv0Qco=G;;Q$OIR&v@hNVltDQ,e=D&yw6)8fs;iW>4e9x{3|b&}3:V'N.bG5gs+O<&MK>7V}@pxA7xAupza''[a,x{Hx-*agU8mN" +
  "Ad6e--{?y1Bo,w%xH5)?bt|69_xKt%*i{|'wx.xrWaiuB7mx'1crapL7x&y6w8)xm%y>z4eW'8|93@&bg:G.N4<sx{@>|KLx|7B[" +
  "zHa61?ca-&{8U.H5|6|_xqxwxau7+laRgl*<+yme}}IC6y7X_Ztm|DZ+-**0C*/lyDw[?+,9p}g1K7d-lydtCA[f,-M[.Z}f[+=Y" +
  "YAxf3xx}U%FE1D5*@4zew%XwYhetSKO%0Fh@-UX|C/z6UD_(RDJ8s?1mA1{[F|:ZGn+MV{@g)A.Y'm1?C?bh,CSn(p-QbJuA+YQe" +
  "AXkj,B?SCSMMI=D+i[f(}Zs-})}V{z/zv11,u{/x*,A9eC6}0V^Sf)h@/-XeYS/f?SUKx'+MK-e.dlG?zY/U}J&xS'hC/)m4,{1(" +
  "--DDKeYDWJ1-9x.''{D,Z1,?kwSKKzJ{*,1jLKmj}Ho]_Se[?--lGDKa8.5[f118H]M#?CeFHqOE[LI1zrf/uw*q:Djwo.p4]_Fb" +
  "h*.2RXN^FY|<<[G/K.$z4FrU&99U|^2%{zrEt{bW38CA:ME[{x{aJvauityi6Z{RIyyJ}>i,:EsVY:SW9&MUJ^^?rm,-,8u<b6}6" +
  "j&yvjf9zmwMA*|j>pyAy(H54K8_E=s?|3vA<IUJJLK*q:p.]|2M^<9EL{zs<zIrZbx{A{[LAy6JS&>:iJ,|-6?jbUwmyMyKo9--V" +
  "}'HH-p%'''p'%-''*^SS*,,s]''bvJ.)7XvvXps:NXxih|u.wB;q4k.2;y.BwiJ+*RgzsC@*.3/W|0xfch[C>0vO&?RsB|Kphdbf" +
  "U<R1Cpp(unZg{Z//hCf1syg:kb+dx[5Jd>I9H&-D&=.Mu{Bv,Gifs.wM&Sv.d1dq,+fvbyuw2':2m=[/.iRs8r,Lpe/+wdeYNr9y" +
  "$b)+dxy1/L+-K}]Ypvs3JDb'rNnd;yf3P''HIwrMIsg/Xu_;vN^ZlG5E'4oRoa%w->n%kDu;eZ&V(a&h/}rKF:{bFv7;Zz?=<oAl" +
  ":SH@FzHwq+1lM6k67;H@8Du(l&Iw(nXVZ:{e}WHR*u(m.CuYs0qO^&2bDvw<GmmdeQl^,|}rkmw;u&O*6Kt|=YqyNYo/'p'xizO_" +
  "KW.Os)F5O}GJx)u?q)xK=l5xJu0Z|U{s7vCq}Nzp1y5w6wefXh};9dW+xQH,+vgzmA+thAOFdIW};qbSiMHqfUy,e}|-Gfm1<ooe" +
  "[,wWEdO[,-wu$y;eAV*vIxHsA(Ale4StIDrtS^p,rKPPSoA_Pr')bvbbI{rJlBB7sK/y0WZ%6yz%M6R0_YF,}4==;7XN]/clt)bh" +
  "lSX[AVrB%4*o0wY6(Ro2D18tY%_]*S5wsZV:<tD0t{l7]>eEwL2Z1}RhbP9EK(c9(Vvc}(uf@zbbzD)bbpy&;'a,b(|+xWgY6yNY" +
  "6JwVr%(B8czQll/@Qe=scGE&Ago<A+38(bQ@tD{+ngQI?vp]}{Z_+mo[Vg{nQFrmmoD)H?V^Pst:$0u_EYMc#0;^bF[nyoxf-9<{" +
  "gMOHiow&kdv)0(;@<-5)i{cp=vgG|MoZa;Mr,xCm2NWIU^+7If(|zgL}D*wA70f*M:KVMIYWDP}V$Vmq|I#FeG1R,}z&S},e0XY|" +
  "?vB9N*glJf9-czMOM='7HF4kRix</mV>J4OEu/J:m1hi}6^?3D*fx=r1mvFa=j6y)Zb<GgQYY<g-=sPA1AdG<pyBz'{}orOU#BYO" +
  "d.%mJdELrsSj^edYJc,(U.&_7}ku>gLEd_di;zzHtweSl@8NDd}dm5jRLdT}ho9pJb$NQM'jL/_}sM$FY-X*eNu*5C'cLo-LxA)I" +
  "mlEc&yY+M=?W>YWK_o_+GcLR=Wd4Y[renDA}KZH1ox?@{/qu1DSxWg4+0aE@5dLD>vJ|YA|I'g=s1:.D5.&t#}p0|<|?S<>Z(uGS" +
  "oAAY){PII?}GaVH1c,M'&LmFL3LoAH(@r*mAl9)SI-[UM}MxSDf|HB7sy0yWKhX,__40OSr)o7(eD1*{R&7%YrZDk8E4>0S%vYzY" +
  "9(EW((w}Qe@0ug(KcXN%bpe&RV1oEH3Nqu+@rR{.gM0tEx{lg0m=[_;08Qz_As*+e$t^|HWkHfJFndIx,:72o-M5oLE@^fHZC#Yy" +
  "S-N&X/FG*l9M,|B{mD>Ue0ADO}ZtEYc3)Y{1d==#1OL}5OQz(8SeDSRL7%t@'^'eNM&uC/}pL)DKWL1HW-Y/>I=|Jt)'H*my*C$0" +
  "[KPyONc_>Oq&;&_EE&<^_mm@Plc1xRyUmK''^#9884,<:Q_GHMg_Cww*[K*_Gqjq3>vj<%<[rj%$itG[H1[5fSeE;[,91XGe9VEl" +
  ">*V.=ejeOc_q;&j,^im<@PEOxR:jePME48;GCwH1vq*lj>qq*H[>G[;fe[E=66I1oXk7ztr02a%UFw^zVC4rtzA*2[/}}0K#hhV(" +
  "6?LL*o1LQAb1m3:v7_DYo,6&l_azW0wz,m/SwmU5}s1MtC,*VKfmLamt|r]m+qtc/vLiiS1d$=Bdt7q>8wkj#le?y/$lt_]Kh/Ad" +
  "d$m5R3?/lt{>LlIJJ|<zdDRt[qZYoq?9={8D-uC,<xMv+0d;kc9,xu?l,LIRpx??vvpR5_Qj5UwJ+rKI$%k0.=k0o?Q*nygzUOKX" +
  "{>_4<ytR|hKK0ukKcKm<tNNwLO(kjGtlt#.fmvML.?Ur%Vi5l@NOOIJ>#5.LK#5J%<<<(ZZCfzC+ZCC0Cf44EOPP&sg>s80)Y]/1" +
  "k]ZBpS%t_RQ}.%trf&B<Ur(t8fBn##<8X.YgNudgYpF&ea(GCHn^%3ZZ;ZQC@'/@jf8e&nU8'GeL:Yp?@A*.=mY1h@Hi]6O[8jY;" +
  "*G^waj8%f8w7'jd1h1i]6;jwfCCmnm?txwaIV=uwV#tn=r0ZGnc;oso2dGX;vi%1/.UWK*CI;Y32jnGass;1vWI6@g>G@Mg+uw<;" +
  "ChhWHh}},0He;YE-pZs_f23qjEu|qmosw_//AGIHViN-r;Y9pq>*^O(mWLHS[r0Z;ncooi91X%d;vLKWCB@g;uCEsW>h;uuEfu3|" +
  "q2SN/_;I*^W[5'96ly'_%eK9paD'cjrrdEd4LlLVVL'''K'_5o5ry'_DcdrKV''4444bb)?0chydnh]vD+t44dtgs}'Bf%-gc%b1" +
  ";]fA@(rg-nrD3qIl)(R3(D1dvbr>:bA|(m(se4yj93Sw<=g>@<#e5j9)de(7lGLdfsjQeN'voB_G|a+.t?]+ufjny5;OrQ*nMxRb" +
  "0?hohl]v+4t@b%c1s3]n;IAl((12vRD:>m9)G9d)sQ(KoBN_|RbG:m5(R'(h;4@##6mwo5WoNv5;/hy+p|zUo]_wjz.Mu(%Dht[j" +
  "[CWywU{D|SCVx@Kze6rb'hhcLNVf{^f0p[aC3;({tM{.;LCdZNH;hphD2+o#M|{aVGfH}FXXq4_r8rkV-VY4=Y>vf[m}G^c9h:dY" +
  "+{LVfl)1rw}_aX{cMlMyQ$)'-['{wo=(dnKy1Lh)0AgrMyBtshW{rLMfm@cCl=I'Nvhp+[](Mxbc6C}|hS@s.nNtA=M;V'I+qoZD" +
  "XXF|}d)V{G_k$KY_'M-*{@cm9jjjv7t$gB&&-f/F;Y<F8h8V'EXvdL(n%(-F(QKLn1xdf(FL77YEYH_'GG/4o]N.G(4gV}4]f&'N" +
  "63^[8oG@V|adfJ(}/Vdz[}c@h<HCXJz(VN_NN_oKYYR=GS(K]11R<l1;11C*ww8q6Z:}L:aw:O?X7G>%WOoqnJvhXiJj7+V'Q?o," +
  "qyv/]B%<h0?p23_;hQBa%wVLj<Lx45RuVQ;m[;VKh([W6'-jC0%u:VRoe&6xD9b0.eBb<n3$iy{tKMgft(jAF:m8>H6Eo1DfPaxd" +
  "ZvRy:8dk[_W=gI__EO+I}lua}XznR,@0Z9{0H5RtGMC*BMK}IO}{R<v/ba=f<o{H}x''=[xiiv,^0=JqZZ@&3r6_7lh<b^pjY;k4" +
  "_LNbb9}fer2uYXj^aJ$I>Q@g[@aNl['@@{Ao|uyEp'w[n(Apd=}aa4:KpPlxm59<Fx_y7:uI*Ic#^@p=cJKJPzn3L9Imv/?uhL4%" +
  ";%WRLux6(&<Ve:BEj3gx<F?Amxnp8IJ@Ibg:_=D?uZKX}4G*9RR0Bab}50&*fji_3Z6=[A'_$Xe9rU@I'p'NQujl:aK}=7Iy9Ss6" +
  "JC(q60?5^7b5Q%wz=Z6%j@bv5rDDV=z%qqz45jT.8^KP6hPJ'{8w-[n+.Cr9{vrvqgvfu1k39#zq<n@K{rf<M^Q8]Ao{+M<R2M@@" +
  "h=h(kDv(DD&lDCgBf22F<kaHAUMVc6#|VZY&0M[@ChqwXIs|F1GaXBttB}H0X,8CDt}?cu+P^#Zf<f3BN6,hq;wVGO<u,kC0)4<u" +
  "wmjb<,em^L?9@d;--trr?JfFffthNn7f*?hy$rsT+{LuM'c|vkDtfcAt='ud=4AKr7CmmhN}wuMhmptVcMls?xvysrVS=PuO/wwI" +
  "(L<Lcwu:[IMSC?wQbTq)%z90LqnrK+[wphc{39o<{8M<k(ID92vmfk[P#G&VY,8wd<;39Z-OktrjL?t@<suyLJACvM=yu=O9cLBK" +
  "@m-@@q-Mu-?U-U|D|@OOvL*DKRXMCDBJmm@OJayKBXKq-NN;*6PP6U[[Q6mH[P+55[PNOQ>Q}S5==B:fg<=G<cIR+<<tY.lhQQY." +
  ",u0smq[OqZwI.1)qqq.$z.)sOyq1Lz566PPw-[*h{zO$'h'w*h0PR0}9905fwV*7Xwefcc55j%0h{[abvbgkCB>CqgclmqI&r[;k" +
  "k<o3xokxSRXy@}??X?+**;qto%xo)+qCgKK,[oFSCr,wv,sRx}[wqT3kt-}/,Bq+*;tCK%g}tv,[kLU8UqLL8E.K.L8E:Z':w,<D" +
  "nw";

const HAS_NATIVE_ZH_PINYIN_LOCALE_COMPARE = (() => {
  try {
    return (
      "alpha".localeCompare("Beta", "zh-CN", { sensitivity: "base" }) < 0 &&
      "安".localeCompare("上", "zh-CN", { sensitivity: "base" }) < 0 &&
      "百".localeCompare("中", "zh-CN", { sensitivity: "base" }) < 0
    );
  } catch {
    return false;
  }
})();

function zhBaseCharWeight(cp: number): number {
  // Class 0: ASCII punctuation / symbols / whitespace
  if (cp <= 0x2f || (cp >= 0x3a && cp <= 0x40) || (cp >= 0x5b && cp <= 0x60) || (cp >= 0x7b && cp <= 0x7f)) {
    return cp;
  }
  // Class 1: ASCII digits 0-9
  if (cp >= 0x30 && cp <= 0x39) {
    return 0x100 + cp;
  }
  // Class 2: CJK Unified Ideographs (U+4E00..U+9FA5) ordered by zh-CN pinyin bucket
  if (cp >= CJK_START && cp <= CJK_END) {
    return 0x200 + CJK_ZH_PINYIN_BUCKETS.charCodeAt(cp - CJK_START);
  }
  // Class 3: ASCII Latin letters A-Z / a-z (case-insensitive)
  if (cp >= 0x41 && cp <= 0x5a) {
    return 0x300 + (cp + 32);
  }
  if (cp >= 0x61 && cp <= 0x7a) {
    return 0x300 + cp;
  }
  // Class 4: Other characters (case-folded when possible)
  const lower = String.fromCharCode(cp).toLowerCase().charCodeAt(0);
  return 0x400 + lower;
}

/**
 * Fallback comparator matching ICU `zh-CN` `{ sensitivity: "base" }` when running on non-ICU
 * engines such as QuickJS (`nsh`). Exported for direct unit testing across all runtimes.
 */
export function compareZhCnBaseFallback(a: string, b: string): number {
  if (a === b) return 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const wa = zhBaseCharWeight(a.charCodeAt(i));
    const wb = zhBaseCharWeight(b.charCodeAt(i));
    if (wa !== wb) return wa - wb;
  }
  return a.length - b.length;
}

/**
 * Compares two strings in `zh-CN` alphabetical / pinyin order (case-insensitive for Latin,
 * pinyin A-Z for Simplified Chinese), consistent across both ICU and QuickJS runtimes.
 */
export function compareZhCnBase(a: string, b: string): number {
  if (HAS_NATIVE_ZH_PINYIN_LOCALE_COMPARE) {
    return a.localeCompare(b, "zh-CN", { sensitivity: "base" });
  }
  return compareZhCnBaseFallback(a, b);
}

const PINYIN_INITIAL_BOUNDARIES: readonly [string, string][] = [
  ["a", "阿"],
  ["b", "八"],
  ["c", "嚓"],
  ["d", "哒"],
  ["e", "妸"],
  ["f", "发"],
  ["g", "旮"],
  ["h", "哈"],
  ["j", "讥"],
  ["k", "咔"],
  ["l", "垃"],
  ["m", "妈"],
  ["n", "拿"],
  ["o", "哦"],
  ["p", "啪"],
  ["q", "期"],
  ["r", "然"],
  ["s", "撒"],
  ["t", "塌"],
  ["w", "挖"],
  ["x", "昔"],
  ["y", "压"],
  ["z", "匝"],
];

/**
 * Extracts lowercase ASCII + zh-CN pinyin initial letters for fast Ctrl+K command palette matching
 * (e.g. "架构审计" -> "jgsj", "项目 ANNA" -> "xmanna"). Zero external deps; works in Bun & QuickJS.
 */
export function extractZhPinyinInitials(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const cp = ch.charCodeAt(0);
    if ((cp >= 0x30 && cp <= 0x39) || (cp >= 0x61 && cp <= 0x7a)) {
      out += ch;
      continue;
    }
    if (cp >= 0x41 && cp <= 0x5a) {
      out += ch.toLowerCase();
      continue;
    }
    if (cp >= CJK_START && cp <= CJK_END) {
      let letter = "";
      for (let b = PINYIN_INITIAL_BOUNDARIES.length - 1; b >= 0; b -= 1) {
        const [init, boundary] = PINYIN_INITIAL_BOUNDARIES[b]!;
        if (compareZhCnBase(ch, boundary) >= 0) {
          letter = init;
          break;
        }
      }
      if (letter) out += letter;
    }
  }
  return out;
}
