export const particles = `
attribute vec4 a, b;
attribute vec2 glyph, prior;
uniform int groupId;
uniform float form, wordScale, logoScale, pull;
uniform vec2 touch;
varying vec3 energy;
varying float halo;

float t, aspect, star, wink;
vec2 p;
vec3 color;
float opacity;
float diameter = 1.;

void stars() {
  p = vec2((a.x-.5)*aspect,(a.y-.48)*size.y/level)*1.27;
  p += .035*vec2(sin(t*.72+b.y*6.),cos(t*.53+b.x*7.));
  p += pointer*.065*(.24+a.z);
  p.x = (fract(.5+p.x/(1.27*aspect)-track*(.18+.84*a.z))-.5)*1.27*aspect;
  opacity = (.13+.55*star)*(.48+.52*wink)*(.24+.36*smoothstep(.14,.3,length(p)));
  opacity *= 1.-.72*smoothstep(.13,.46,-p.y);
  diameter = .58+.64*a.z+star*(1.4*wink+1.2);
  color = mix(ice,pearl,a.w);
}

void dunes() {
  float z = a.y;
  float depth = .7+.65*z;
  float flow = t*(.012+.013*z);
  float x = (fract(a.x+flow-track*(.40+.66*z))-.5)*aspect*1.29;
  float y;
  if (a.w<.19) {
    float f = fract(z+t*(.102+.074*a.z));
    y = line+f*f*(.075+.32*pow(a.w/.19,1.4));
    x += .025*sin(15.*f+x*9.+b.z*5.)+.035*f*b.x;
    opacity = (1.-f*f)*(.10+.32*wink+.25*star);
    color = mix(gold,pearl,a.z);
    diameter = .68+.68*a.z+1.3*star;
  } else if (a.w<.31) {
    float h = fract(z+t*.09);
    y = line-h*h*.26;
    x += .037*sin(h*93.+7.*x+t)*b.z;
    opacity = (.085+.32*wink)*exp(-h*3.2)*(.34+1.2*bell((x-.10*sin(t*.9))*6.));
    color = mix(vec3(.96,.39,.18),pearl,a.z);
    diameter = .72+a.z*1.03;
  } else {
    float sigma = .0026+.026*sq(a.w)+.012*sq(sin(7.*x+z*9.+t));
    y = tide(x,z*1.25,t)+b.x*sigma+.009*sin(14.*x+16.*z+t*2.);
    float d = y-line;
    color = mix(vec3(1.,.39,.112),vec3(1.,.49,.38),sat(d*9.));
    color = mix(color,vec3(.30,.30,1.),smoothstep(.09,.28,d+.11*z));
    color = mix(color,vec3(.67,.75,1.),.23*step(.55,z));
    color = mix(color,vec3(1.,.87,.61),.38*star);
    opacity = (.07+.075*step(.62,a.z)+.34*star+.09*wink)*smoothstep(-.004,.018,d);
    opacity *= .38+.9*smoothstep(.02,.42,abs(x));
    opacity *= 1.-.86*bell(x*4.5)*bell(y*6.2);
    diameter = (.54+.72*a.z+1.3*star)*depth;
  }
  p = vec2(x+pointer.x*.021*depth,y);
  opacity *= 1.+.64*bell((abs(x)-fract(.33*t)*aspect*.78)*14.);
  p.y = line+(p.y-line)*(1.+.14*sin(PI*form)+.42*release);
  p.y += sign(b.y)*door*(.28+.57*a.z);
}

void letters() {
  vec2 goal = glyph*wordScale;
  float spread = 1.-smoothstep(0.,1.,(form-.23*a.z)*1.3);
  float fly = smoothstep(0.,1.,(release-.22*a.z)*1.28);
  float loose = max(spread,fly);
  float wobble = sin(t*2.5+b.y*1.8+goal.x*25.);
  p = goal+vec2(wobble,cos(t*3.+b.x*1.8+goal.y*16.))*.00106;
  vec2 src = vec2((a.x-.5)*aspect*1.02,line+.015*b.x);
  vec2 dst = vec2(goal.x*.5+b.x*.45,line+sign(b.y)*(.48+.44*a.w));
  p = mix(mix(p,src,spread),dst,fly);
  p += b.yx*vec2(.14,.085)*sin(loose*PI);
  float ghost = step(.88,a.w);
  float wind = .5+.5*sin(goal.x*33.+goal.y*17.+t*2.2);
  p.y += ghost*sq(wind)*.023*b.y;
  float linger = logoScale>0. ? smoothstep(.34,1.,spread) : 0.;
  float bend = sin(PI*linger);
  vec2 from = prior*logoScale;
  from.y += .117*bend*sin(TAU*a.x+t);
  p = mix(p,from,linger);
  float drift = logoScale>0. ? 1.-smoothstep(.25,.68,spread) : 1.;
  p.x += direction*rush*((.055+.14*a.y)*spread*drift-.115*bend*(.46+a.z));
  color = mix(vec3(1.,.89,.75),mix(gold,pearl,a.z),sat(loose*1.5+ghost*.6));
  opacity = (.48+.29*wink+.24*star)*(logoScale>0. ? .93-.61*loose*(1.-linger) : .92-.69*loose);
  opacity *= (.85+.15*wink)*(1.-.88*smoothstep(.79,.99,fly));
  diameter = .74+.52*a.z+.46*star;
}

void sparks(float impact) {
  float tail = b.w;
  float speed = 1.+4.*sin(PI*release);
  if (b.z<.12) {
    float angle = TAU*a.x+.05*t;
    float radius = (.31+.73*a.y)*(1.-tail*(.009+impact*.42));
    p = radius*vec2(cos(angle),sin(angle))*(1.+door*a.z);
    opacity = impact*(.32+.53*wink);
    color = gold;
  } else if (a.w<.47) {
    float f = fract(a.x+t*(.16+.12*a.y));
    float x = (fract(a.y-track*(.5+.51*a.z))-.5)*aspect*1.14;
    x += .03*sin(4.*f+12.*x+t*.56);
    p = vec2(x,line+(.22+.28*a.z)*f*f-tail*(.003+.017*star)*speed);
    color = mix(gold,pearl,a.z);
    opacity = .39*(1.-f)*(.18+star+wink*.47);
  } else {
    float knot = floor(a.w*9.)/9.;
    float v = fract(a.x+t*(.056+.018*knot)-.72*track);
    float x = (v-.5)*aspect*1.29-.025*tail*(.5+.5*a.y)*speed;
    float spread = smoothstep(.02,.52,abs(x));
    float wave = .115+.098*sin(7.5*x+1.15*t+knot*3.+sin(8.*x-t))+.057*sin(14.*x-t*.91+knot*4.2);
    float height = wave*(.17+1.06*spread)+.044*knot;
    p = vec2(x,line+height+.013*b.x*sq(a.z)+.024*pointer.x*x);
    color = mix(vec3(1.,.42,.11),vec3(.54,.38,1.),smoothstep(.015,.25,height));
    color = mix(color,vec3(1.,.78,.59),.68*star);
    float sparkle = .45+.55*sq(.5+.5*cos(4.*TAU*a.x+4.*t));
    opacity = .088*(.32+sparkle+star)*spread;
  }
  p.y += sign(b.x)*door*(.6+1.1*a.y)*.4;
  opacity *= (1.-.94*tail)*(1.+2.*impact);
}

void streaks() {
  float depth = .18+.82*sq(a.y);
  float knot = floor(a.w*14.)/14.;
  float span = .007+.136*depth*sq(a.z);
  float along = fract(a.x-track*(.62+1.97*depth)+.013*t);
  float x = (along-.5)*aspect*1.48+direction*rush*span*b.w;
  float lane = sin(5.*knot+t*.6);
  opacity = (.11+.68*star+.14*wink)*(.49+.98*bell((x-head)*6.));
  if (b.z<.38) {
    p = vec2(x,(a.w-.57)*size.y/level);
    color = mix(ice,pearl,.33+.33*lane);
    opacity *= (.76+.99*star)*smoothstep(.16,.43,length(p));
  } else {
    float d = (x-head)*direction;
    float peak = bell((d-.16)*3.);
    float rise = .028+.095*knot*knot+.039*lane;
    float jet = peak*rise*(.36+.64*sin(6.*d+4.*knot+t*.79));
    p = vec2(x,line+.008*lane+jet+.007*b.x*(1.+peak));
    if (b.z<.55) p.y = line-.17*sq(a.w)*(.14+peak)+.012*b.x;
    color = mix(gold,pearl,.23+.75*star);
    opacity *= .83+1.27*peak;
  }
  opacity *= rush*(1.-.96*b.w);
}

void main() {
  t = clock;
  aspect = size.x/level;
  star = pow(a.z,14.);
  wink = .56+.44*sin(t*(1.5+3.*a.y)+a.w*38.);
  float impact = sin(PI*door);
  if (groupId==0) stars();
  else if (groupId==1) dunes();
  else if (groupId==2) letters();
  else if (groupId==3) sparks(impact);
  else streaks();

  vec2 d = p-touch-vec2(0.,line);
  float force = pull*exp(-dot(d,d)*83.);
  p += force*(d*.68+vec2(-d.y,d.x)*.45)*(groupId==2 ? .48 : 1.);
  opacity *= (1.+.58*force)*(1.-.55*smoothstep(.18,.4,-p.y));
  float flare = step(.971,b.z)*step(.78,a.z);
  gl_PointSize = min(max(1.,diameter*density)*(1.+3.8*flare),52.);
  gl_Position = vec4(2.*((p-vec2(0.,line))*level/size+center)-1.,0.,1.);
  energy = tint(color)*opacity*(1.+.47*impact);
  halo = groupId>=3 ? -1. : flare;
}
`

export const dot = `
varying vec3 energy;
varying float halo;
void main() {
  float core = 1.;
  if (halo>=0.) {
    vec2 xy = gl_PointCoord*2.-1.;
    float d = dot(xy,xy);
    core = halo>.5 ? exp(-d*77.)*1.8+.18*exp(-d*5.) : max(0.,1.-d);
  }
  gl_FragColor = vec4(energy*core,0.);
}
`
