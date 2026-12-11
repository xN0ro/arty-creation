'use strict';
// Attendance-only projection. Do not spread financial records or payment identifiers.
function attendanceBooking(booking,canOpenOrder=false){
  return {
    id:booking.id,eventId:booking.eventId,name:booking.name,email:booking.email,phone:booking.phone,
    ...(canOpenOrder&&booking.sourceOrderId?{sourceOrderId:String(booking.sourceOrderId)}:{}),
    guests:booking.guests,status:booking.status,bookedAt:booking.bookedAt,
    checkedInCount:booking.checkedInCount,
    emailDelivery:{status:booking.emailDelivery?.status||'not_sent'},
    tickets:(booking.tickets||[]).map(t=>({id:t.id,code:t.code,holderName:t.holderName,admissions:t.admissions,status:t.status,checkedInAt:t.checkedInAt||''}))
  };
}
module.exports={attendanceBooking};
